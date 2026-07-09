-- 内测反馈第二轮 · 入库家族第一期 · S1:units 来源标记 + 导入私有桶。
--
-- 只增不改、可重复执行(幂等)。在 Supabase SQL Editor 执行一次即可。
-- 上游:《施工提示词_多格式入库与保真导入_V1》§1。

-- ── 1.1 units 增加来源标记 ──────────────────────────────────────────────
-- 默认 'generated':既有数据语义不变(全部视为 AI 生成)。
-- 'imported' = 用户逐字导入的内容,gen_unit 永不静默覆盖它(§6 防覆盖的根)。
alter table public.units
  add column if not exists source text not null default 'generated';

-- 约束用 DO 块包裹,保证「不存在才加」,可重复执行。
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'units_source_chk'
  ) then
    alter table public.units
      add constraint units_source_chk
      check (source in ('generated', 'imported'));
  end if;
end $$;

-- ── 1.2 导入溯源信息(原文件名/格式/导入时间)────────────────────────────
-- 形如 { "filename":"心学笔记.md", "format":"md", "imported_at":"ISO8601" }
alter table public.units
  add column if not exists import_meta jsonb;

-- ── 1.3 导入私有桶 imports ──────────────────────────────────────────────
-- 路径命名空间隔离:imports/{auth.uid()}/{uuid}.{ext}
-- 客户端只负责上传;抽取由 Edge Function 用 service role 读取(不信任客户端解析)。
insert into storage.buckets (id, name, public)
values ('imports', 'imports', false)
on conflict (id) do nothing;

-- RLS:用户只能在自己 uid 命名空间下读写对象。
-- storage.foldername(name) 把对象路径按 '/' 切片,[1] 即第一段 = uid。
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'imports_owner_rw'
  ) then
    create policy imports_owner_rw on storage.objects
      for all to authenticated
      using (
        bucket_id = 'imports'
        and (storage.foldername(name))[1] = auth.uid()::text
      )
      with check (
        bucket_id = 'imports'
        and (storage.foldername(name))[1] = auth.uid()::text
      );
  end if;
end $$;
