-- 开放验证版 · Stage 1:登录 + 准入 + 额度改造(《施工提示词_开放验证版准入与额度改造_App版Stage1》)。
--
-- 把「封闭内测脚手架」整体换成「开放验证版」:
--   邀请从「准入门槛」变为「额度激励」;空间上限从硬编码 3 改为 per-user 可累加额度。
--
-- 安全原则:额度 / 邀请 / 核销的判断与写入全部在服务端
--   (SECURITY DEFINER 函数 / service role),客户端连自己的额度列都改不了。
--
-- 只增不改、可重复执行(幂等)。在 Supabase SQL Editor 执行一次即可。
-- 跑完后照《Stage1》§11 逐条「试着弄坏它」验收。

-- ════════════════════════════════════════════════════════════════════
-- §1 数据模型:可累加的空间额度
-- ════════════════════════════════════════════════════════════════════

-- 1.1 四个额度来源(可叠加)。
alter table public.app_users
  add column if not exists base_space_quota   integer not null default 2,
  add column if not exists referral_bonus     integer not null default 0,  -- 被邀请甜头(0/1)
  add column if not exists invite_space_bonus integer not null default 0,  -- 邀请他人累加(0..3)
  add column if not exists member_space_quota integer not null default 0,  -- 预埋,本步恒 0
  add column if not exists invited_count      integer not null default 0;  -- 我成功邀请的累计人数(展示用,不封顶)

-- 邀请关系列(Step 5 已建过,这里兜底保证存在)。
alter table public.app_users
  add column if not exists invited_by uuid;

-- 1.2 有效额度 = 四者之和(generated 列自动一致,改不乱)。
alter table public.app_users
  add column if not exists space_quota integer
    generated always as
      (base_space_quota + referral_bonus + invite_space_bonus + member_space_quota) stored;

-- 1.3 每用户一个持久、可复用的邀请码。
alter table public.app_users
  add column if not exists referral_code text unique;

-- ════════════════════════════════════════════════════════════════════
-- §2 空间上限触发器:改读 space_quota,不再写死 3
-- ════════════════════════════════════════════════════════════════════
-- 触发器本身(trg_space_limit)Step 5 已建;这里只 replace 函数体即可生效。
create or replace function public.enforce_space_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_quota integer;
begin
  select space_quota into v_quota from public.app_users where id = new.user_id;
  if (select count(*) from public.spaces where user_id = new.user_id) >= coalesce(v_quota, 2) then
    raise exception 'SPACE_LIMIT_REACHED';
  end if;
  return new;
end; $$;

-- ════════════════════════════════════════════════════════════════════
-- §3 handle_new_user:新用户自动给基础额度 + 邀请码
-- ════════════════════════════════════════════════════════════════════
-- 任何来源(OAuth / 邮箱)新建的用户都自动:base_space_quota=2 + 唯一 referral_code。
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_code text; v_ok boolean := false;
begin
  insert into public.app_users (id, display_name, base_space_quota)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'name', split_part(coalesce(new.email,''),'@',1)),
          2)
  on conflict (id) do nothing;

  -- 分配唯一 referral_code(碰撞重试)。
  while not v_ok loop
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    begin
      update public.app_users set referral_code = v_code
       where id = new.id and referral_code is null;
      v_ok := true;
    exception when unique_violation then
      v_ok := false;  -- 换码重试
    end;
  end loop;
  return new;
end; $$;

-- 对已存在的老用户做一次性回填(他们还没有 referral_code)。
do $$
declare r record; v_code text;
begin
  for r in select id from public.app_users where referral_code is null loop
    loop
      v_code := upper(substr(md5(random()::text || clock_timestamp()::text),1,8));
      begin
        update public.app_users set referral_code = v_code where id = r.id;
        exit;
      exception when unique_violation then continue;
      end;
    end loop;
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════
-- §4 邀请:可复用 + 双边奖励 + 封顶(服务端 RPC)
-- ════════════════════════════════════════════════════════════════════
-- 每人一个持久可复用的 referral_code;被邀请者登录后客户端调本 RPC 应用邀请关系。
-- 必须服务端做:要改邀请者(别人)的额度行,RLS 会拦普通客户端;
-- SECURITY DEFINER 内置校验后安全越过 RLS。
create or replace function public.apply_referral(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_invitee uuid := auth.uid();
  v_inviter uuid;
  v_already uuid;
begin
  if v_invitee is null then
    return jsonb_build_object('applied', false, 'reason', 'not_authenticated');
  end if;

  select invited_by into v_already from public.app_users where id = v_invitee;
  if v_already is not null then               -- 幂等:已被邀请过,直接无操作返回
    return jsonb_build_object('applied', false, 'reason', 'already_referred');
  end if;

  select id into v_inviter from public.app_users
   where referral_code = upper(trim(p_code));
  if v_inviter is null then
    return jsonb_build_object('applied', false, 'reason', 'invalid_code');
  end if;

  if v_inviter = v_invitee then               -- 禁止自邀
    return jsonb_build_object('applied', false, 'reason', 'self_referral');
  end if;

  -- 给被邀请者:记录关系 + 甜头 +1(带 race 守卫)。
  update public.app_users
     set invited_by = v_inviter, referral_bonus = 1
   where id = v_invitee and invited_by is null;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'already_referred');
  end if;

  -- 给邀请者:额度累加 +1(封顶 3) + 人数计数 +1(不封顶,仅展示)。
  -- invited_count 写在邀请者自己行上,使「已邀请人数」可由本人 RLS 读取——
  -- 否则要 count 别人的 invited_by 行,owner-only RLS 读不到(《Stage1》§7 的实现修正)。
  update public.app_users
     set invite_space_bonus = least(invite_space_bonus + 1, 3),
         invited_count      = invited_count + 1
   where id = v_inviter;

  return jsonb_build_object('applied', true);
end $$;

revoke all on function public.apply_referral(text) from public;
grant execute on function public.apply_referral(text) to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §6.1 开放注册安全阀:app_config.registration_open
-- ════════════════════════════════════════════════════════════════════
-- 应急刹车(token 成本异常时一键收紧),日常为 true。登录页未登录也要读,故 anon 可读。
create table if not exists public.app_config (
  key   text primary key,
  value jsonb not null
);
alter table public.app_config enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'app_config'
      and policyname = 'app_config_read'
  ) then
    create policy app_config_read on public.app_config
      for select to anon, authenticated using (true);
  end if;
end $$;
-- 不建写策略 = 客户端改不了;只你在 Dashboard / service role 改。

insert into public.app_config (key, value)
values ('registration_open', 'true'::jsonb)
on conflict (key) do nothing;

-- ════════════════════════════════════════════════════════════════════
-- §8 额度字段的写入收口(安全关键)
-- ════════════════════════════════════════════════════════════════════
-- 普通用户对 app_users 只能改安全列(显示名、关于我记忆);额度列一律不可改。
-- handle_new_user / apply_referral 是 SECURITY DEFINER,以属主身份运行,不受此限。
revoke update on public.app_users from authenticated;
grant update (display_name, memory) on public.app_users to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §9 token 用量监控(取代全局上限 N 的成本可见性)
-- ════════════════════════════════════════════════════════════════════
create table if not exists public.llm_usage (
  id bigint generated always as identity primary key,
  user_id uuid,
  task text, tier text, model text,
  prompt_tokens int, completion_tokens int, total_tokens int,
  created_at timestamptz not null default now()
);
alter table public.llm_usage enable row level security;
-- 不开放给客户端:只 service role 写、你在 Dashboard 看;不建普通用户策略 = 客户端读不到。

create or replace view public.llm_usage_daily as
  select date_trunc('day', created_at) as day,
         count(*) as calls, sum(total_tokens) as total_tokens
  from public.llm_usage group by 1 order by 1 desc;
