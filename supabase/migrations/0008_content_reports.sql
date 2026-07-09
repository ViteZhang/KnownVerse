-- 上架合规补全 · Stage 2 §2:AI 回答举报入口(谷歌生成式 AI 政策硬要求)。
--
-- 含生成式 AI 的 App 必须提供「举报不当输出」的入口。最小实现:
-- 登录用户可对某条 AI 回答插入一条举报记录(只插自己的);不开放读(你在 Dashboard 看)。
--
-- 注:question_id 用 uuid —— 与 public.questions 主键(gen_random_uuid)一致;
-- 实时回答尚未落库时可为 null(仍记录 reason/detail,不阻塞举报)。
--
-- 只增不改、可重复执行。在 Supabase SQL Editor 执行一次即可。

create table if not exists public.content_reports (
  id          bigint generated always as identity primary key,
  reporter_id uuid not null default auth.uid(),
  question_id uuid,                 -- 被举报的那条 AI 回答(questions.id);未落库时为 null
  reason      text,                 -- 用户选择 / 填写的原因
  detail      text,
  created_at  timestamptz not null default now()
);

alter table public.content_reports enable row level security;

-- 只允许登录用户插入「自己作为 reporter」的记录;不建 select 策略 = 客户端读不到任何举报。
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'content_reports'
      and policyname = 'insert own report'
  ) then
    create policy "insert own report" on public.content_reports
      for insert to authenticated with check (reporter_id = auth.uid());
  end if;
end $$;

create index if not exists content_reports_created_at_idx
  on public.content_reports (created_at desc);
