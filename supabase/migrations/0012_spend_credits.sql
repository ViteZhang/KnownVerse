-- 商业化 Phase 3 · Slice 3:扣费收口 —— spend_credits + 免费档懒重置。
-- (《施工提示词_网页版商业化_积分制Phase3》§3 §6)
--
-- 设计取舍(相对文档的说明):
--   文档 §3 的 spend_credits 用 auth.uid() 并 grant 给 authenticated。但现有 ai-task
--   Edge Function 全程 service-role + 靠 spaceId 驱动、不带 JWT(verify_jwt=false),
--   auth.uid() 在那儿恒为 null。故本片改为:
--     · spend_credits(p_user,...) 显式收「要扣谁」,由 ai-task 用 service-role 传入
--       「空间所有者」(spaces.user_id)—— 扣费绑定到资源所有者,不依赖 JWT 透传。
--     · 三个函数一律 revoke 掉 public/authenticated 执行权,只 service_role 可调
--       —— 比原设计更严:客户端连 spend 都调不到,只能被服务端代扣。
--   读余额(余额条)另给 get_credit_status(),它用 auth.uid()、grant 给 authenticated,
--   在「读之前」触发一次懒重置。
--
-- 只增不改、可重复执行。在 Supabase SQL Editor 执行一次。跑完照 §14 逐条验收。

-- ════════════════════════════════════════════════════════════════════
-- §3.1 到期懒重置:读/扣前调一次。免费用户靠它每月刷新;
--       会员的 period 由 webhook 维护在未来(next_billed_at),故不会触发。
-- ════════════════════════════════════════════════════════════════════
create or replace function public.ensure_credit_period(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_end timestamptz; v_purchased int; v_status text; v_grant int; v_free int; v_member int;
begin
  select current_period_end, purchased_balance into v_end, v_purchased
    from public.user_credits where user_id = p_user for update;
  if not found then return; end if;                 -- 无积分行(理论不该发生),不动
  if v_end is not null and now() < v_end then return; end if;   -- 未到期,不动

  select free_monthly_credits, member_monthly_credits into v_free, v_member
    from public.billing_config where id;
  select status into v_status from public.subscriptions where user_id = p_user;
  v_grant := case when v_status = 'active' then v_member else v_free end;

  -- 直接对齐到「当月自然月的下月 1 号」:保证 period_end 一定在未来、单次发放,
  -- 避免文档写法里 old_end + 1month 仍在过去时被反复重置、重复发放的隐患。
  update public.user_credits
     set granted_balance = v_grant,
         current_period_end = date_trunc('month', now()) + interval '1 month',
         updated_at = now()
   where user_id = p_user;

  insert into public.credit_ledger(user_id, delta, reason, balance_after)
  values (p_user, v_grant,
          case when v_status = 'active' then 'grant_member' else 'grant_free' end,
          v_grant + coalesce(v_purchased, 0));
end $$;

-- ════════════════════════════════════════════════════════════════════
-- §3.2 扣费:原子、防并发透支、可幂等。先扣 granted、后扣 purchased。
-- ════════════════════════════════════════════════════════════════════
create or replace function public.spend_credits(
  p_user uuid, p_cost int, p_reason text, p_idem text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare g int; p int; from_g int; from_p int; v_prev jsonb;
begin
  if p_user is null then return jsonb_build_object('ok', false, 'reason', 'no_user'); end if;
  if p_cost is null or p_cost < 0 then return jsonb_build_object('ok', false, 'reason', 'bad_cost'); end if;

  -- 幂等:同 idem_key 已扣过,回放旧结果不重扣(重试/失败后同键重试都安全)。
  if p_idem is not null then
    select jsonb_build_object('ok', true, 'reason', 'idempotent_replay', 'balance', balance_after)
      into v_prev from public.credit_ledger where user_id = p_user and idem_key = p_idem limit 1;
    if v_prev is not null then return v_prev; end if;
  end if;

  perform public.ensure_credit_period(p_user);

  select granted_balance, purchased_balance into g, p
    from public.user_credits where user_id = p_user for update;   -- 行锁,防并发透支
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_credits_row'); end if;

  if coalesce(g,0) + coalesce(p,0) < p_cost then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_credits',
                              'balance', coalesce(g,0) + coalesce(p,0));
  end if;

  from_g := least(g, p_cost);          -- 先扣 granted(会重置的桶先花掉)
  from_p := p_cost - from_g;           -- 不够再扣 purchased(加购持久桶)
  update public.user_credits
     set granted_balance = g - from_g, purchased_balance = p - from_p, updated_at = now()
   where user_id = p_user;

  insert into public.credit_ledger(user_id, delta, reason, idem_key, balance_after)
  values (p_user, -p_cost, p_reason, p_idem, g + p - p_cost);

  return jsonb_build_object('ok', true, 'balance', g + p - p_cost);
end $$;

-- ════════════════════════════════════════════════════════════════════
-- §3.3 余额读取(给余额条):auth.uid() + 读前懒重置。
-- ════════════════════════════════════════════════════════════════════
create or replace function public.get_credit_status()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); g int; p int; v_end timestamptz; v_status text;
        v_free int; v_member int;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  perform public.ensure_credit_period(v_user);

  select granted_balance, purchased_balance, current_period_end into g, p, v_end
    from public.user_credits where user_id = v_user;
  select status into v_status from public.subscriptions where user_id = v_user;
  select free_monthly_credits, member_monthly_credits into v_free, v_member
    from public.billing_config where id;

  return jsonb_build_object(
    'ok', true,
    'granted', coalesce(g,0), 'purchased', coalesce(p,0),
    'balance', coalesce(g,0) + coalesce(p,0),
    'monthly', case when v_status = 'active' then v_member else v_free end,
    'period_end', v_end,
    'status', coalesce(v_status, 'none'));
end $$;

-- ════════════════════════════════════════════════════════════════════
-- §8 权限收口:扣费/重置只服务端可调;余额读取给登录用户。
-- ════════════════════════════════════════════════════════════════════
revoke all on function public.ensure_credit_period(uuid) from public;
revoke all on function public.spend_credits(uuid,int,text,text) from public;
revoke all on function public.get_credit_status() from public;

grant execute on function public.ensure_credit_period(uuid) to service_role;
grant execute on function public.spend_credits(uuid,int,text,text) to service_role;
grant execute on function public.get_credit_status() to authenticated, service_role;
