-- 运营后台 · 看板 + 激活码管理(《施工提示词_运营后台_看板与激活码管理_Web版》§1–§4)
--
-- 后台要做的两件事 —— 跨用户读(看板)与生成/管理激活码 —— 恰恰是现有 RLS 按设计不放行的:
--   · credit_codes 故意无任何策略      = 客户端读不到(防拖库枚举未使用的码)
--   · user_credits / credit_ledger / spaces 只能读自己
--   · generate_credit_codes 已对 authenticated revoke
-- 因此整个后台不直连表,一律走带 is_admin 硬门禁的 SECURITY DEFINER RPC。这次连「读」也收口在服务端。
--
-- 纯 additive:不改 generate_credit_codes / redeem_credit_code / grant_credits / spend_credits /
-- billing_config / apply_referral 一个字节,只新增两列 + 一个门禁助手 + 一组 admin_* 包装函数。
-- 幂等,可重复执行。在 Supabase SQL Editor 于 0016 之后执行一次。
--
-- ⚠️ 跑完本迁移后,创始人须手动开自己那一行(没有任何「自助升管理员」入口):
--     update public.app_users set is_admin = true where id = '<你的 user_id>';

-- ════════════════════════════════════════════════════════════════════
-- §1 数据模型:两处小增量
-- ════════════════════════════════════════════════════════════════════

-- 1.1 管理员标记(单一布尔即够,不做角色细分)
alter table public.app_users
  add column if not exists is_admin boolean not null default false;
comment on column public.app_users.is_admin is
  '运营后台门禁。仅创始人手动开启,无任何自助入口;所有 admin_* RPC 第一行校验它。';

-- 1.2 激活码售价(¥营收/退出线统计口径)
alter table public.credit_codes
  add column if not exists price_cny numeric;
comment on column public.credit_codes.price_cny is
  '该码对应的人民币售价;活动/白嫖码留空 = 不计入营收流水';

-- ════════════════════════════════════════════════════════════════════
-- §2 门禁助手:所有 admin_* 的第一行
-- ════════════════════════════════════════════════════════════════════
-- 设计说明:admin_* 系列都 grant execute to authenticated,意味着任何登录用户都能「调用」——
-- 但函数内第一行的 is_admin 判断会挡掉非管理员,抛 FORBIDDEN、不吐任何数据。
-- 这就是门禁所在;安全不寄托在「前端不显示入口」上。
--
-- ⚠️ 为什么每处 revoke 都要显式写 anon:Supabase 项目默认带
--    `alter default privileges in schema public grant execute on functions to anon, authenticated, service_role`,
--    新建函数会自动给 anon 一份**显式**授权。而 `revoke ... from public` 撤的是 PUBLIC 伪角色,
--    撤不掉那份显式授权 —— 结果就是未登录用户也能调进函数体(虽然仍被 is_admin 挡住、拿不到数据)。
--    2026-07-27 越权自检实测到了这一点:未登录状态下拿到的是我们自己抛的 FORBIDDEN,
--    而不是「permission denied for function」。防线守住了,但那是多余的攻击面,故显式撤掉 anon。
create or replace function public.is_current_user_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.app_users where id = auth.uid()), false);
$$;
revoke all on function public.is_current_user_admin() from public, anon;
grant execute on function public.is_current_user_admin() to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §3 看板 RPC(看用户与用量)
-- ════════════════════════════════════════════════════════════════════

-- 3.1 顶部聚合 + 退出线
create or replace function public.admin_dashboard_stats()
returns jsonb language plpgsql security definer set search_path = public as $$
declare j jsonb;
begin
  if not public.is_current_user_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  select jsonb_build_object(
    'total_users',           (select count(*) from public.app_users),
    'new_users_7d',          (select count(*) from auth.users where created_at > now()-interval '7 days'),
    -- 活跃学习者:近 7 天有 learning_events(单元完成/提问,不含签到)—— 对齐《终版》§9 埋点口径
    'active_learners_7d',    (select count(distinct user_id) from public.learning_events
                                where created_at > now()-interval '7 days'),
    'month_spend',           coalesce((select -sum(delta) from public.credit_ledger
                                where delta<0 and created_at >= date_trunc('month', now())),0),
    'codes_redeemed_total',  (select count(*) from public.credit_codes where redeemed_by is not null),
    'credits_redeemed_total',coalesce((select sum(credits) from public.credit_codes where redeemed_by is not null),0),
    -- 相对文档多一个 revenue_total:原型「累计核销」卡要显示「回收 N 积分 · ¥M」,
    -- 少了它就得为一个数字再调一次 admin_codes_summary。
    'revenue_total',         coalesce((select sum(price_cny) from public.credit_codes
                                where redeemed_by is not null),0),
    -- 退出线两项:每周核销 >10 笔 或 月流水 >¥3000 → 该上正式支付了
    'redeemed_7d',           (select count(*) from public.credit_codes where redeemed_at > now()-interval '7 days'),
    'revenue_month',         coalesce((select sum(price_cny) from public.credit_codes
                                where redeemed_at >= date_trunc('month', now())),0)
  ) into j;
  return j;
end $$;
revoke all on function public.admin_dashboard_stats() from public, anon;
grant execute on function public.admin_dashboard_stats() to authenticated;

-- 3.2 用户列表(搜索 + 排序 + 分页)
-- 读 auth.users 拿邮箱/注册/最近登录 —— SECURITY DEFINER 以属主(postgres)身份运行,
-- 可读 auth schema 并越过各表 RLS。last_active_at = 最后一次学习事件,退化到最后登录时间。
--
-- ⚠️ CTE 内一律用短别名(uid/dn/em/…),不与 RETURNS TABLE 的输出参数同名:
--    plpgsql 里输出参数即变量,WHERE 中写裸 display_name / email 会报「column reference is ambiguous」。
create or replace function public.admin_list_users(
  p_search text default null, p_sort text default 'active',
  p_limit int default 50, p_offset int default 0)
returns table(user_id uuid, display_name text, email text,
  free_balance int, paid_balance int, spaces_count int,
  total_spend int, invites_count int, last_active_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_current_user_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  return query
  with enriched as (
    select u.id as uid,
           u.display_name::text as dn,
           au.email::text as em,             -- auth.users.email 是 varchar,必须转 text 才匹配返回类型
           au.created_at as reg_at,
           coalesce(uc.free_balance,0) as fb, coalesce(uc.paid_balance,0) as pb,
           (select count(*)::int from public.spaces s where s.user_id=u.id) as sc,
           coalesce((select -sum(cl.delta)::int from public.credit_ledger cl
                     where cl.user_id=u.id and cl.delta<0),0) as spend,
           (select count(*)::int from public.app_users iv where iv.invited_by=u.id) as inv,
           coalesce((select max(le.created_at) from public.learning_events le where le.user_id=u.id),
                    au.last_sign_in_at) as last_act
    from public.app_users u
    join auth.users au on au.id = u.id
    left join public.user_credits uc on uc.user_id = u.id
  )
  select uid, dn, em, fb, pb, sc, spend, inv, last_act, reg_at
  from enriched
  where p_search is null or p_search=''
     or dn ilike '%'||p_search||'%'
     or em ilike '%'||p_search||'%'
  order by
    case when p_sort='spend'  then spend                          end desc nulls last,
    case when p_sort='paid'   then pb                             end desc nulls last,
    case when p_sort='reg'    then extract(epoch from reg_at)     end desc nulls last,
    case when p_sort='active' then extract(epoch from last_act)   end desc nulls last,
    last_act desc nulls last
  limit p_limit offset p_offset;
end $$;
revoke all on function public.admin_list_users(text,text,int,int) from public, anon;
grant execute on function public.admin_list_users(text,text,int,int) to authenticated;

-- 3.3 单用户流水(抽屉用)
create or replace function public.admin_user_ledger(p_user_id uuid, p_limit int default 50)
returns table(delta int, reason text, balance_after int, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_current_user_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  return query
  select cl.delta, cl.reason::text, cl.balance_after, cl.created_at
  from public.credit_ledger cl
  where cl.user_id = p_user_id
  order by cl.created_at desc
  limit p_limit;
end $$;
revoke all on function public.admin_user_ledger(uuid,int) from public, anon;
grant execute on function public.admin_user_ledger(uuid,int) to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- §4 激活码 RPC(生成 / 列表 / 汇总 / 作废)
-- ════════════════════════════════════════════════════════════════════

-- 4.1 生成:包装现有 generate_credit_codes,不改原函数;附带 price_cny。
-- 原函数虽已对 public/authenticated revoke,但本函数 SECURITY DEFINER 以属主身份运行,
-- 属主仍有执行权,故可正常内部调用 —— 原函数一行不改。
create or replace function public.admin_generate_codes(
  p_count int, p_credits int, p_batch text default null,
  p_note text default null, p_price_cny numeric default null)
returns table(code text) language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if not public.is_current_user_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if p_count is null or p_count < 1 or p_count > 200 then raise exception 'INVALID_COUNT'; end if;
  if p_credits is null or p_credits < 1 then raise exception 'INVALID_CREDITS'; end if;

  for v_code in
    select gc.code from public.generate_credit_codes(p_count, p_credits, p_batch, p_note) gc
  loop
    if p_price_cny is not null then
      update public.credit_codes set price_cny = p_price_cny where credit_codes.code = v_code;
    end if;
    code := v_code; return next;
  end loop;
end $$;
revoke all on function public.admin_generate_codes(int,int,text,text,numeric) from public, anon;
grant execute on function public.admin_generate_codes(int,int,text,text,numeric) to authenticated;

-- 4.2 列表(状态推导 + 批次/状态/关键词过滤 + 分页 + 兑换人名)
-- 同 3.2:内层一律短别名,避开与输出参数(code/credits/status/…)的变量歧义。
create or replace function public.admin_list_codes(
  p_status text default 'all', p_batch text default 'all',
  p_search text default null, p_limit int default 100, p_offset int default 0)
returns table(code text, credits int, price_cny numeric, batch text, note text,
  status text, redeemer text, redeemed_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_current_user_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  return query
  select t.cd, t.cr, t.pr, t.bt, t.nt, t.st, t.rd, t.rat, t.cat
  from (
    select c.code::text as cd, c.credits as cr, c.price_cny as pr,
           c.batch::text as bt, c.note::text as nt,
           case when not c.active then 'void'
                when c.redeemed_by is not null then 'used'
                when c.expires_at is not null and c.expires_at < now() then 'expired'
                else 'unused' end as st,
           (select a.display_name::text from public.app_users a where a.id = c.redeemed_by) as rd,
           c.redeemed_at as rat, c.created_at as cat
    from public.credit_codes c
    where (p_batch='all' or c.batch = p_batch)
      and (p_search is null or p_search=''
           or c.code ilike '%'||p_search||'%' or c.note ilike '%'||p_search||'%')
  ) t
  where (p_status='all' or t.st = p_status)
  order by t.cat desc
  limit p_limit offset p_offset;
end $$;
revoke all on function public.admin_list_codes(text,text,text,int,int) from public, anon;
grant execute on function public.admin_list_codes(text,text,text,int,int) to authenticated;

-- 4.3 汇总条(已发/已核销/未兑沉淀/营收)+ 状态分布 + 批次清单
-- 相对文档多返回 by_status 与 batches:前端的状态 chips 计数与批次下拉都要全量口径,
-- 而 admin_list_codes 是分页的、只能看到当前一页,故在这里一并算好,省一次往返、也免得计数不自洽。
create or replace function public.admin_codes_summary(p_batch text default 'all')
returns jsonb language plpgsql security definer set search_path = public as $$
declare j jsonb; s jsonb; b jsonb;
begin
  if not public.is_current_user_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;

  select jsonb_build_object(
    'issued',         count(*),
    'used',           count(*) filter (where redeemed_by is not null),
    'used_credits',   coalesce(sum(credits) filter (where redeemed_by is not null),0),
    'unused_credits', coalesce(sum(credits) filter
                        (where redeemed_by is null and active and (expires_at is null or expires_at>now())),0),
    'revenue',        coalesce(sum(price_cny) filter (where redeemed_by is not null),0)
  ) into j
  from public.credit_codes
  where p_batch='all' or batch=p_batch;

  -- 状态分布(受当前批次过滤影响,与列表口径一致)
  select jsonb_build_object(
    'all',    count(*),
    'unused', count(*) filter (where active and redeemed_by is null
                               and (expires_at is null or expires_at>now())),
    'used',   count(*) filter (where redeemed_by is not null),
    'void',   count(*) filter (where not active),
    'expired',count(*) filter (where active and redeemed_by is null
                               and expires_at is not null and expires_at<now())
  ) into s
  from public.credit_codes
  where p_batch='all' or batch=p_batch;

  -- 批次下拉:永远全量,不受当前过滤影响(否则选中一个批次后就再也切不回别的)
  select coalesce(jsonb_agg(bt order by bt desc), '[]'::jsonb) into b
  from (select distinct batch as bt from public.credit_codes where batch is not null) q;

  return j || jsonb_build_object('by_status', s, 'batches', b);
end $$;
revoke all on function public.admin_codes_summary(text) from public, anon;
grant execute on function public.admin_codes_summary(text) to authenticated;

-- 4.4 作废(只对未兑换的码;已兑换的作废无意义且绝不能动用户已到账的积分)
create or replace function public.admin_void_code(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_norm text; v_n int;
begin
  if not public.is_current_user_admin() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  v_norm := upper(trim(p_code));
  update public.credit_codes set active = false
   where code = v_norm and redeemed_by is null and active;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_voidable');  -- 不存在/已兑换/已停用
  end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.admin_void_code(text) from public, anon;
grant execute on function public.admin_void_code(text) to authenticated;
