-- 纯积分制 · Slice 1b:积分核心函数 + 触发器/RPC 改造。
-- (《施工提示词_纯积分制与激活码_终版》§3、§4、§5.1、§7;新用户初始化)
--
-- 依赖 0014 的 schema。只增不改、可重复执行。在 Supabase SQL Editor 于 0014 之后执行一次。
--
-- 相对文档的两处有意偏离(§0「更优实现先说明再改」):
--   1) spend_credits 保留 Phase 3 的 (p_user,…) service-role 签名,不改为文档的 auth.uid()+authenticated。
--      因为 ai-task 全程 service-role、无 JWT,auth.uid() 在那儿恒 null。计量类扣费(建空间/单元/问 AI)
--      走 service-role 代扣「空间所有者」;只有纯用户端动作(签到/兑换/邀请)才用 auth.uid()。
--   2) 建空间的 50 扣费不做独立 create_space_with_credits RPC,而在 ai-task 访谈入口用 spend_credits 代扣
--      (访谈本就在 ai-task 里跑)。本片先备好 spend_credits 接受 reason='space_creation',接线在 Slice 3。

-- ════════════════════════════════════════════════════════════════════
-- §1 删除月度重置(纯积分制无重置)
-- ════════════════════════════════════════════════════════════════════
drop function if exists public.ensure_credit_period(uuid);

-- ════════════════════════════════════════════════════════════════════
-- §2 grant_credits:统一入账口(新手包/签到/邀请/激活码;将来接真实支付也走这里)
-- ════════════════════════════════════════════════════════════════════
create or replace function public.grant_credits(
  p_user uuid, p_amount int, p_reason text, p_idem text, p_to_paid boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_prev jsonb;
begin
  if p_amount <= 0 then return jsonb_build_object('ok', false, 'reason', 'invalid_amount'); end if;

  if p_idem is not null then                                     -- 幂等
    select jsonb_build_object('ok', true, 'reason', 'idempotent_replay', 'balance', balance_after)
      into v_prev from public.credit_ledger
     where user_id = p_user and idem_key = p_idem limit 1;
    if v_prev is not null then return v_prev; end if;
  end if;

  insert into public.user_credits(user_id) values (p_user) on conflict (user_id) do nothing;

  if p_to_paid then
    update public.user_credits set paid_balance = paid_balance + p_amount,
           updated_at = now() where user_id = p_user;
  else
    update public.user_credits set free_balance = free_balance + p_amount,
           updated_at = now() where user_id = p_user;
  end if;

  insert into public.credit_ledger(user_id, delta, reason, idem_key, balance_after)
  select p_user, p_amount, p_reason, p_idem, free_balance + paid_balance
    from public.user_credits where user_id = p_user;

  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.grant_credits(uuid,int,text,text,boolean) from public, authenticated;
grant execute on function public.grant_credits(uuid,int,text,text,boolean) to service_role;
-- 说明:其他 SECURITY DEFINER 函数(redeem/apply_referral)以属主身份调用,不受 grant 限制。

-- ════════════════════════════════════════════════════════════════════
-- §3 每日签到:主键防重领 + 上限门槛防囤积(auth.uid(),给登录用户)
-- ════════════════════════════════════════════════════════════════════
create or replace function public.claim_daily_credits()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Shanghai')::date;
  v_amount int; v_cap int; f int; v_give int;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;

  select daily_checkin_credits, free_balance_cap into v_amount, v_cap
    from public.billing_config where id;

  insert into public.user_credits(user_id) values (v_user) on conflict (user_id) do nothing;
  select free_balance into f from public.user_credits where user_id = v_user for update;

  -- 上限门槛:免费桶 ≥ cap 则签到成功但发 0(不囤积 = 不产生成本)。
  v_give := case when coalesce(f,0) >= v_cap then 0 else v_amount end;

  begin
    insert into public.daily_checkins(user_id, checkin_date, credits_granted)
    values (v_user, v_today, v_give);
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'already_claimed_today');
  end;

  if v_give > 0 then
    update public.user_credits set free_balance = f + v_give, updated_at = now()
     where user_id = v_user;
    insert into public.credit_ledger(user_id, delta, reason, idem_key, balance_after)
    select v_user, v_give, 'daily_checkin', 'checkin:'||v_today::text,
           free_balance + paid_balance from public.user_credits where user_id = v_user;
  end if;

  return jsonb_build_object('ok', true, 'granted', v_give, 'capped', (v_give = 0));
end $$;
revoke all on function public.claim_daily_credits() from public;
grant execute on function public.claim_daily_credits() to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §4 扣费(service-role 代扣;新列 free/paid;先扣免费桶后扣充值桶)
-- ════════════════════════════════════════════════════════════════════
create or replace function public.spend_credits(
  p_user uuid, p_cost int, p_reason text, p_idem text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare g int; p int; from_g int; from_p int; v_prev jsonb;
begin
  if p_user is null then return jsonb_build_object('ok', false, 'reason', 'no_user'); end if;
  if p_cost is null or p_cost < 0 then return jsonb_build_object('ok', false, 'reason', 'bad_cost'); end if;

  if p_idem is not null then                                     -- 幂等(重试防重扣)
    select jsonb_build_object('ok', true, 'reason', 'idempotent_replay', 'balance', balance_after)
      into v_prev from public.credit_ledger where user_id = p_user and idem_key = p_idem limit 1;
    if v_prev is not null then return v_prev; end if;
  end if;

  select free_balance, paid_balance into g, p
    from public.user_credits where user_id = p_user for update;   -- 行锁,防并发透支
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_credits_row'); end if;

  if coalesce(g,0) + coalesce(p,0) < p_cost then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_credits',
                              'balance', coalesce(g,0) + coalesce(p,0));
  end if;

  from_g := least(g, p_cost);          -- 先扣免费桶
  from_p := p_cost - from_g;           -- 不够再扣充值桶
  update public.user_credits
     set free_balance = g - from_g, paid_balance = p - from_p, updated_at = now()
   where user_id = p_user;

  insert into public.credit_ledger(user_id, delta, reason, idem_key, balance_after)
  values (p_user, -p_cost, p_reason, p_idem, g + p - p_cost);

  return jsonb_build_object('ok', true, 'balance', g + p - p_cost);
end $$;
revoke all on function public.spend_credits(uuid,int,text,text) from public, authenticated;
grant execute on function public.spend_credits(uuid,int,text,text) to service_role;

-- ════════════════════════════════════════════════════════════════════
-- §5 余额读取(给余额条 / 签到组件):auth.uid()。返回新桶字段 + 签到态。
-- ════════════════════════════════════════════════════════════════════
create or replace function public.get_credit_status()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); g int; p int; v_cap int; v_ci int;
        v_today date; v_checked boolean;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;

  select free_balance, paid_balance into g, p from public.user_credits where user_id = v_user;
  select free_balance_cap, daily_checkin_credits into v_cap, v_ci from public.billing_config where id;
  v_today := (now() at time zone 'Asia/Shanghai')::date;
  select exists(select 1 from public.daily_checkins
                 where user_id = v_user and checkin_date = v_today) into v_checked;

  return jsonb_build_object(
    'ok', true,
    'free', coalesce(g,0), 'paid', coalesce(p,0),
    'balance', coalesce(g,0) + coalesce(p,0),
    'free_cap', v_cap, 'checkin_credits', v_ci, 'checked_today', coalesce(v_checked,false),
    -- 兼容旧前端(Web 重写后删):
    'granted', coalesce(g,0), 'purchased', coalesce(p,0), 'status', 'none', 'monthly', 0);
end $$;
revoke all on function public.get_credit_status() from public;
grant execute on function public.get_credit_status() to authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- §6 激活码:批量生成(创始人 service-role 跑)+ 兑换 RPC(用户端唯一入口)
-- ════════════════════════════════════════════════════════════════════
-- 6.1 批量生成。格式 KV-XXXX-XXXX-XXXX(32 字母表剔除易混字符,≈60bit 熵)。
create or replace function public.generate_credit_codes(
  p_count int, p_credits int, p_batch text default null, p_note text default null)
returns table(code text) language plpgsql security definer set search_path = public as $$
declare i int; j int; v_code text; v_seg text;
  v_alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- 剔除 0 O 1 I L
begin
  for i in 1..p_count loop
    loop
      v_code := 'KV';
      for j in 1..3 loop
        v_seg := (select string_agg(
                    substr(v_alphabet, 1+floor(random()*length(v_alphabet))::int, 1), '')
                  from generate_series(1,4));
        v_code := v_code || '-' || v_seg;
      end loop;
      begin
        insert into public.credit_codes(code, credits, batch, note)
        values (v_code, p_credits, p_batch, p_note);
        exit;
      exception when unique_violation then continue;       -- 撞码重生成
      end;
    end loop;
    code := v_code; return next;
  end loop;
end $$;
revoke all on function public.generate_credit_codes(int,int,text,text) from public, authenticated;
grant execute on function public.generate_credit_codes(int,int,text,text) to service_role;
-- 用法:select * from public.generate_credit_codes(10, 1000, '2026-08', '¥29.9 档');

-- 6.2 兑换 RPC。原子核销 + 限速 + 统一错误(不可被用来探测码是否存在)。
create or replace function public.redeem_credit_code(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_credits int; v_fails int; v_norm text;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  v_norm := upper(trim(p_code));

  -- 限速:10 分钟内失败 5 次则锁定,防暴力猜码。
  select count(*) into v_fails from public.code_attempts
   where user_id = v_user and attempted_at > now() - interval '10 minutes';
  if v_fails >= 5 then return jsonb_build_object('ok', false, 'reason', 'too_many_attempts'); end if;

  -- 原子核销:UPDATE ... WHERE redeemed_by is null 即并发守卫。
  update public.credit_codes
     set redeemed_by = v_user, redeemed_at = now()
   where code = v_norm
     and redeemed_by is null
     and active
     and (expires_at is null or expires_at > now())
  returning credits into v_credits;

  if v_credits is null then
    insert into public.code_attempts(user_id) values (v_user);
    -- 统一错误:不区分「不存在 / 已使用 / 已过期」。
    return jsonb_build_object('ok', false, 'reason', 'invalid_code');
  end if;

  perform public.grant_credits(v_user, v_credits, 'redeem_code', 'code:'||v_norm, true);  -- 进充值桶
  return jsonb_build_object('ok', true, 'credits', v_credits);
end $$;
revoke all on function public.redeem_credit_code(text) from public;
grant execute on function public.redeem_credit_code(text) to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §7 空间硬上限:改读 space_hard_cap(纯防滥用;空间收费改由积分承担)
-- ════════════════════════════════════════════════════════════════════
create or replace function public.enforce_space_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_cap int;
begin
  select space_hard_cap into v_cap from public.billing_config where id;
  if (select count(*) from public.spaces where user_id = new.user_id) >= coalesce(v_cap, 50) then
    raise exception 'SPACE_LIMIT_REACHED';
  end if;
  return new;
end; $$;

-- 停用列标注(不做破坏性迁移;generated space_quota 保留但 enforce 已不读它)。
comment on column public.app_users.base_space_quota   is '【已停用】空间改为按积分购买,enforce_space_limit 改读 space_hard_cap';
comment on column public.app_users.referral_bonus     is '【已停用】邀请奖励改为送积分,见 apply_referral';
comment on column public.app_users.invite_space_bonus is '【已停用】同上';
comment on column public.app_users.member_space_quota is '【已停用】无会员体系';

-- ════════════════════════════════════════════════════════════════════
-- §8 新用户初始化:建号即发新手包 150 进【充值桶】(免费桶 0)
-- ════════════════════════════════════════════════════════════════════
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_code text; v_ok boolean := false; v_welcome int;
begin
  insert into public.app_users (id, display_name, base_space_quota)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'name', split_part(coalesce(new.email,''),'@',1)),
          2)
  on conflict (id) do nothing;

  -- 唯一 referral_code(碰撞重试)。
  while not v_ok loop
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    begin
      update public.app_users set referral_code = v_code
       where id = new.id and referral_code is null;
      v_ok := true;
    exception when unique_violation then v_ok := false;
    end;
  end loop;

  -- 纯积分制:新手包 150 进充值桶(免费桶上限 100 会超;放充值桶=永久属于你、不触发上限)。
  select welcome_credits into v_welcome from public.billing_config where id;
  insert into public.user_credits(user_id, free_balance, paid_balance)
  values (new.id, 0, coalesce(v_welcome, 150))
  on conflict (user_id) do nothing;
  insert into public.credit_ledger(user_id, delta, reason, idem_key, balance_after)
  values (new.id, coalesce(v_welcome, 150), 'welcome_bonus',
          'welcome:'||new.id::text, coalesce(v_welcome, 150))
  on conflict (user_id, idem_key) where idem_key is not null do nothing;

  return new;
end; $$;

-- ════════════════════════════════════════════════════════════════════
-- §9 邀请:从送空间改为送积分(保留全部原有守卫)
-- ════════════════════════════════════════════════════════════════════
create or replace function public.apply_referral(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_invitee uuid := auth.uid(); v_inviter uuid; v_already uuid;
  v_amount int; v_max int; v_times int;
begin
  if v_invitee is null then return jsonb_build_object('applied', false, 'reason', 'not_authenticated'); end if;

  select invited_by into v_already from public.app_users where id = v_invitee;
  if v_already is not null then return jsonb_build_object('applied', false, 'reason', 'already_referred'); end if;

  select id into v_inviter from public.app_users where referral_code = upper(trim(p_code));
  if v_inviter is null then return jsonb_build_object('applied', false, 'reason', 'invalid_code'); end if;
  if v_inviter = v_invitee then return jsonb_build_object('applied', false, 'reason', 'self_referral'); end if;

  update public.app_users set invited_by = v_inviter
   where id = v_invitee and invited_by is null;                  -- race 守卫
  if not found then return jsonb_build_object('applied', false, 'reason', 'already_referred'); end if;

  -- 邀请者人数计数(展示用,不封顶;不再动 space bonus)。
  update public.app_users set invited_count = invited_count + 1 where id = v_inviter;

  select referral_credits, referral_inviter_max_times into v_amount, v_max
    from public.billing_config where id;

  -- 被邀请方:一次性 +50 进免费桶。
  perform public.grant_credits(v_invitee, v_amount, 'referral_invitee',
                               'ref_in:'||v_invitee::text, false);

  -- 邀请方:+50 进免费桶,累计封顶 5 次(按流水计数,可审计;两 reason 分开防误计)。
  select count(*) into v_times from public.credit_ledger
   where user_id = v_inviter and reason = 'referral_inviter';
  if v_times < v_max then
    perform public.grant_credits(v_inviter, v_amount, 'referral_inviter',
                                 'ref_out:'||v_invitee::text, false);
  end if;

  return jsonb_build_object('applied', true, 'credits', v_amount);
end $$;
revoke all on function public.apply_referral(text) from public;
grant execute on function public.apply_referral(text) to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- 备注:subscriptions / paddle_events 表本片不动(Paddle 停用休眠)。
--   handle_new_user 不再写 subscriptions 行;老行留着无害。Web 重写后再清理。
-- ════════════════════════════════════════════════════════════════════
