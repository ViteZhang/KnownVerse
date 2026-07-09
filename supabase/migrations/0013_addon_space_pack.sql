-- 商业化 Phase 3 · Slice 6:加购空间包的持久分量。
-- (《施工提示词_网页版商业化_积分制Phase3》§11)
--
-- 空间包购买必须持久:不能塞进 member_space_quota(那个在取消会员时被清零),
-- 故新增独立分量 addon_space_bonus,并纳入 generated space_quota 之和。
-- 客户端不可写(沿用 0006 的列级 grant:只 display_name/memory 可更新,本列不在其中)。
--
-- 只增不改、可重复执行。在 Supabase SQL Editor 执行一次。

-- 1) 新增持久加购空间分量。
alter table public.app_users
  add column if not exists addon_space_bonus integer not null default 0;

-- 2) 重建 generated space_quota,把新分量加进总和。
--    generated 列不能直接改表达式,只能 drop 后按新表达式重建(名字不变,读取方无感)。
alter table public.app_users drop column if exists space_quota;
alter table public.app_users
  add column space_quota integer
    generated always as
      (base_space_quota + referral_bonus + invite_space_bonus + member_space_quota + addon_space_bonus) stored;
