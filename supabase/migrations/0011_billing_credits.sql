-- 商业化 Phase 3 · Slice 1:订阅 + 积分 + 审计 + 事件去重 的数据模型。
-- (《施工提示词_网页版商业化_积分制Phase3》§1 §2 §4)
--
-- 本片只加「订阅—积分—计量」这层外壳的真源表 + billing_config 单一真源 +
-- 新老用户的积分初始化。不碰任何内容 / 学习功能,不接 Paddle(那是 Slice 2)。
--
-- 安全原则:积分 / 订阅 / 空间额度的判断与写入一律在服务端
--   (SECURITY DEFINER 函数 / service role / Edge Function)。
--   客户端只读权益结果,绝不能写自己的积分、订阅、额度列。
--
-- 只增不改、可重复执行(幂等)。在 Supabase SQL Editor 执行一次即可。
-- 跑完后照《Phase3》§14 逐条「试着弄坏它」验收。

-- ════════════════════════════════════════════════════════════════════
-- §1 数据模型:订阅 + 积分 + 审计 + 事件去重
-- ════════════════════════════════════════════════════════════════════

-- 1.1 订阅真源(Paddle 事件驱动;Slice 2 才写入,这里先建表)
create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'none',                 -- none/active/past_due/canceled
  tier   text,                                          -- 'pro'(本 Phase 单档)
  current_period_end timestamptz,                       -- Paddle next_billed_at
  paddle_subscription_id text unique,
  paddle_customer_id text,
  updated_at timestamptz not null default now()
);
alter table public.subscriptions enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='subscriptions' and policyname='sub_read_own') then
    create policy sub_read_own on public.subscriptions for select using (user_id = auth.uid());
  end if;
end $$;
-- 无 insert/update/delete 策略 = 客户端只读;写入只走 service role(Edge Function)。

-- 1.2 积分余额:两个桶
create table if not exists public.user_credits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_balance   integer not null default 0,   -- 月度发放,到期重置
  purchased_balance integer not null default 0,   -- 加购,持久不重置
  current_period_end timestamptz,                 -- 本轮发放到期(懒重置锚点)
  updated_at timestamptz not null default now()
);
alter table public.user_credits enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='user_credits' and policyname='uc_read_own') then
    create policy uc_read_own on public.user_credits for select using (user_id = auth.uid());
  end if;
end $$;
-- 同样:客户端只读;写入只走 SECURITY DEFINER 函数 / service role。

-- 1.3 积分流水(审计;正=发放/加购,负=消耗)
create table if not exists public.credit_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  delta integer not null,
  reason text not null,                            -- grant_free/grant_member/purchase/unit_generation/ask_ai/refund
  idem_key text,                                   -- 幂等键(重试防重扣)
  balance_after integer,
  created_at timestamptz not null default now()
);
alter table public.credit_ledger enable row level security;
create unique index if not exists credit_ledger_idem
  on public.credit_ledger(user_id, idem_key) where idem_key is not null;

do $$
begin
  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='credit_ledger' and policyname='cl_read_own') then
    create policy cl_read_own on public.credit_ledger for select using (user_id = auth.uid());
  end if;
end $$;

-- 1.4 Paddle 事件去重(webhook 重放不重复发积分)
create table if not exists public.paddle_events (
  event_id text primary key,
  event_type text,
  received_at timestamptz not null default now()
);
alter table public.paddle_events enable row level security;  -- 无策略,客户端不可读

-- ════════════════════════════════════════════════════════════════════
-- §2 billing_config:所有数字的单一真源
-- ════════════════════════════════════════════════════════════════════
create table if not exists public.billing_config (
  id boolean primary key default true check (id),    -- 单行表
  free_monthly_credits int not null default 80,
  member_monthly_credits int not null default 800,
  cost_unit_generation int not null default 10,
  cost_ask_ai int not null default 1,
  member_space_cap int not null default 50,
  -- Paddle price id(你在 Paddle 后台建好后填进来,见《Phase3》§12)
  price_pro_yearly text, price_pro_monthly text,
  price_credit_pack text, price_space_pack text,
  credit_pack_amount int not null default 300,       -- 积分包给多少积分
  space_pack_amount int not null default 5,
  updated_at timestamptz not null default now()
);
insert into public.billing_config (id) values (true) on conflict do nothing;

-- 客户端只读的「公开子集」(不暴露任何密钥;price id 是公开的,可给)
create or replace view public.billing_config_public as
  select free_monthly_credits, member_monthly_credits, cost_unit_generation, cost_ask_ai,
         member_space_cap, price_pro_yearly, price_pro_monthly, price_credit_pack, price_space_pack,
         credit_pack_amount, space_pack_amount
  from public.billing_config where id = true;
grant select on public.billing_config_public to anon, authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §4 新用户初始化积分 + 老用户回填
-- ════════════════════════════════════════════════════════════════════
-- 4.1 扩展既有 handle_new_user:建号即发免费积分 + 建 subscriptions 行。
--     沿用 0006 的额度 / 邀请码逻辑不动,只在 return new 之前追加两段 insert。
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

  -- 积分制(Phase 3):建号即发免费月度积分 + 设周期(懒重置锚点)。
  insert into public.user_credits(user_id, granted_balance, current_period_end)
  values (new.id, (select free_monthly_credits from public.billing_config where id),
          date_trunc('month', now()) + interval '1 month')
  on conflict (user_id) do nothing;

  -- 订阅真源:建号即有一行 status='none'。
  insert into public.subscriptions(user_id, status) values (new.id, 'none')
  on conflict (user_id) do nothing;

  return new;
end; $$;

-- 4.2 老用户一次性回填(还没有 user_credits / subscriptions 行的)
insert into public.user_credits(user_id, granted_balance, current_period_end)
select id, (select free_monthly_credits from public.billing_config where id),
       date_trunc('month', now()) + interval '1 month'
from public.app_users a
where not exists (select 1 from public.user_credits u where u.user_id = a.id);

insert into public.subscriptions(user_id, status)
select id, 'none' from public.app_users a
where not exists (select 1 from public.subscriptions s where s.user_id = a.id);
