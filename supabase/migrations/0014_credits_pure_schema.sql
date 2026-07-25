-- 纯积分制 · Slice 1a:数据模型与线上数据迁移。
-- (《施工提示词_纯积分制与激活码_终版》§0–§2、§4;本文替代 Phase 3 Paddle 订阅制)
--
-- 商业模式转向:废弃 Paddle 在线订阅/会员;改为单一积分货币,充值 = 线下微信转账 + 激活码。
-- 本片只动「schema + 线上数据迁移」,不建函数(函数在 0015),不删 Paddle 表(休眠保留)。
--
-- 相对 Phase 3(0011–0013)的结构性变更:
--   · user_credits.granted_balance   → free_balance   (免费所得:新手包除外的签到/邀请;上限 100;先扣)
--   · user_credits.purchased_balance → paid_balance   (充值所得:激活码;无上限、永不过期;后扣)
--   · 删除 current_period_end + 月度重置概念(0015 会 drop ensure_credit_period)
--   · billing_config 增加纯积分字段;Paddle/会员字段保留但停用(view 暂做超集,Web 重写后清理)
--   · 新增 daily_checkins / credit_codes / code_attempts
--
-- 安全原则:积分的判断与写入一律服务端;credit_codes 客户端完全不可读(防拖库枚举未用的码)。
-- 只增不改、可重复执行(幂等)。在 Supabase SQL Editor 执行一次。跑完照 §11 验收。

-- ════════════════════════════════════════════════════════════════════
-- §A user_credits:两桶改名 + 删周期(幂等:仅在旧列还在时改名)
-- ════════════════════════════════════════════════════════════════════
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='user_credits' and column_name='granted_balance') then
    alter table public.user_credits rename column granted_balance to free_balance;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='user_credits' and column_name='purchased_balance') then
    alter table public.user_credits rename column purchased_balance to paid_balance;
  end if;
end $$;

alter table public.user_credits drop column if exists current_period_end;

comment on column public.user_credits.free_balance is '免费桶:签到/邀请所得。不过期;余额≥free_balance_cap 时不再发签到。先被扣。';
comment on column public.user_credits.paid_balance is '充值桶:激活码/新手包所得。不过期、无上限、不受 cap 影响。后被扣。';

-- ════════════════════════════════════════════════════════════════════
-- §B billing_config:纯积分字段(单一真源)。Paddle/会员旧列保留不删。
-- ════════════════════════════════════════════════════════════════════
alter table public.billing_config
  add column if not exists welcome_credits            int not null default 150,
  add column if not exists daily_checkin_credits      int not null default 5,
  add column if not exists free_balance_cap           int not null default 100,
  add column if not exists referral_credits           int not null default 50,
  add column if not exists referral_inviter_max_times int not null default 5,
  add column if not exists cost_space_creation        int not null default 50,
  add column if not exists space_hard_cap             int not null default 50;
-- cost_unit_generation(默认 10)/ cost_ask_ai(默认 1)沿用 0011 已有列,数值与新方案一致。

-- 锁定数值(《终版》§20)。⚠️ 积分单价「待标定」(§35):用真实通义单价标定三动作成本后,
--   只在此处改定,标定前不对外公布定价。若你已在 SQL Editor 手调过配置,勿重复运行本段。
update public.billing_config set
  welcome_credits = 150,
  daily_checkin_credits = 5,
  free_balance_cap = 100,
  referral_credits = 50,
  referral_inviter_max_times = 5,
  cost_space_creation = 50,
  cost_unit_generation = 10,
  cost_ask_ai = 1,
  space_hard_cap = 50
where id;

-- 公开子集:新方案字段 + 旧字段(Paddle 休眠期兼容,Web 重写后再瘦身)。
-- 不暴露 referral_inviter_max_times(纯服务端封顶逻辑,客户端无需)。
-- 旧视图(0011)列序不同,CREATE OR REPLACE 不能改列序/列名,先 drop 再建。
drop view if exists public.billing_config_public;
create view public.billing_config_public as
  select
    -- 新方案(纯积分)
    welcome_credits, daily_checkin_credits, free_balance_cap, referral_credits,
    cost_space_creation, cost_unit_generation, cost_ask_ai, space_hard_cap,
    -- 旧字段(Paddle/会员休眠兼容;勿在新代码里使用)
    free_monthly_credits, member_monthly_credits, member_space_cap,
    price_pro_yearly, price_pro_monthly, price_credit_pack, price_space_pack,
    credit_pack_amount, space_pack_amount
  from public.billing_config where id = true;
grant select on public.billing_config_public to anon, authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §C 新表:每日签到 / 激活码 / 兑换失败尝试
-- ════════════════════════════════════════════════════════════════════

-- C.1 每日签到(主键即防重复领取;按 UTC+8 计日)。
create table if not exists public.daily_checkins (
  user_id uuid not null references auth.users(id) on delete cascade,
  checkin_date date not null,
  credits_granted integer not null,       -- 实际发放(达上限时为 0)
  created_at timestamptz not null default now(),
  primary key (user_id, checkin_date)
);
alter table public.daily_checkins enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies
    where schemaname='public' and tablename='daily_checkins' and policyname='dc_read_own') then
    create policy dc_read_own on public.daily_checkins for select using (user_id = auth.uid());
  end if;
end $$;

-- C.2 激活码(线下微信转账的「人肉支付渠道」)。
create table if not exists public.credit_codes (
  code text primary key,
  credits integer not null,
  batch text,
  note text,                              -- 对账用:对应谁的哪笔转账
  redeemed_by uuid references auth.users(id),
  redeemed_at timestamptz,
  expires_at timestamptz,                 -- 可空 = 永久有效
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.credit_codes enable row level security;
-- ⚠️ 故意不建任何 RLS 策略 = 客户端完全不可读不可写。本表最大安全风险点:
--    若给了 select 策略,用户可直接拖库拿到全部未使用的码。写入/兑换只走服务端函数。

-- C.3 兑换失败尝试(防暴力猜码;客户端不可读)。
create table if not exists public.code_attempts (
  user_id uuid not null,
  attempted_at timestamptz not null default now()
);
create index if not exists code_attempts_idx on public.code_attempts(user_id, attempted_at desc);
alter table public.code_attempts enable row level security;   -- 无策略,客户端不可读

-- ════════════════════════════════════════════════════════════════════
-- §D 线上数据迁移(平迁 + 新手包补差到 150)
-- ════════════════════════════════════════════════════════════════════
-- 决策:老用户不吃亏。free_balance 平迁(超上限截到 100);再按新政一次性补发
-- 新手包 150 进【充值桶】,idem='welcome:'||id 与 handle_new_user 同键 → 永不重复。
-- (老用户仍保留其历史 free 余额,故实际略优于新用户——这是「不吃亏」的有意选择。)

-- D.1 免费桶截到上限(老用户旧 granted=80 ≤ 100,通常无变化;防御性截断)。
update public.user_credits uc
   set free_balance = least(uc.free_balance, (select free_balance_cap from public.billing_config where id)),
       updated_at = now()
 where uc.free_balance > (select free_balance_cap from public.billing_config where id);

-- D.2 新手包 150 补差进充值桶(仅对尚无 welcome_bonus 流水的用户;CTE 保证入账与流水原子一致)。
with wanted as (
  select uc.user_id, (select welcome_credits from public.billing_config where id) as amt
    from public.user_credits uc
),
granted as (
  insert into public.credit_ledger(user_id, delta, reason, idem_key, balance_after)
  select w.user_id, w.amt, 'welcome_bonus', 'welcome:'||w.user_id::text, 0  -- balance_after 见 D.3 修正
    from wanted w
  -- credit_ledger_idem 是 partial unique index(where idem_key is not null),
  -- ON CONFLICT 必须重复该谓词才能匹配到它,否则报「no unique constraint matching」。
  on conflict (user_id, idem_key) where idem_key is not null do nothing
  returning user_id, delta
)
update public.user_credits uc
   set paid_balance = uc.paid_balance + g.delta, updated_at = now()
  from granted g
 where uc.user_id = g.user_id;

-- D.3 修正上一步流水里占位的 balance_after(=当前真实总额)。仅补差刚发生的那批。
update public.credit_ledger cl
   set balance_after = uc.free_balance + uc.paid_balance
  from public.user_credits uc
 where cl.user_id = uc.user_id
   and cl.reason = 'welcome_bonus'
   and cl.balance_after = 0;
