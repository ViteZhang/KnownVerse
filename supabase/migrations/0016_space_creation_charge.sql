-- 纯积分制 · Slice 3:建空间扣费的客户端入口。
-- (《施工提示词_纯积分制与激活码_终版》§5.3、§6)
--
-- 计量接线全景(核对现有 ai-task 后的最终形态):
--   · 单元生成 / 问 AI:ai-task 已在调 LLM 前用 service-role spend_credits(p_user,…) 扣费,
--     幂等键=unitId / questionId。设计为「付一次可无限重试到成功」(idempotent_replay),
--     故失败不退款、重试不重扣 —— 已满足「不出现扣了钱没内容」,本片不改 ai-task。
--   · 建空间:成本从第一轮访谈就发生,须在访谈开始前扣。空间行是客户端建(createSpace),
--     访谈在 ai-task 里跑,二者不在一个事务 —— 故不用文档的 create_space_with_credits(它把
--     扣费+建行放一个事务),改为一个「客户端可调、auth.uid() 认人」的扣费 RPC,由前端在
--     「确认并开始访谈」时调用,idem=客户端一次性 uuid(重试/放弃后重来同键不重扣)。
--
-- 只增不改、可重复执行。在 Supabase SQL Editor 于 0014/0015 之后执行一次。

create or replace function public.spend_space_creation(p_idem text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_cost int;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'reason', 'not_authenticated'); end if;
  if p_idem is null or length(trim(p_idem)) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'missing_idem');
  end if;

  select cost_space_creation into v_cost from public.billing_config where id;

  -- 复用统一扣费口(service-role 版;本函数为 SECURITY DEFINER,以属主身份可调)。
  -- 幂等键前缀 'space:' 与单元(unitId)/问 AI(questionId)命名空间分开。
  return public.spend_credits(v_user, coalesce(v_cost, 50), 'space_creation', 'space:'||trim(p_idem));
end $$;
revoke all on function public.spend_space_creation(text) from public;
grant execute on function public.spend_space_creation(text) to authenticated;
