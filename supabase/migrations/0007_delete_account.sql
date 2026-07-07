-- 上架合规补全 · Stage 2 §1:应用内账号删除(苹果 5.1.1(v) / 谷歌数据删除硬要求)。
--
-- 安全原则:删除全部在服务端原子完成。本文件提供「数据侧」的原子清理函数;
-- 「认证用户(auth.users)」的删除需 service role,由 delete-account Edge Function
-- 在本函数成功后再调 auth.admin.deleteUser() 完成(客户端拿不到 service key)。
--
-- 原子性:整个函数体在单个事务里执行 —— 任一步失败则全部回滚,不会「删一半」。
-- 幂等:重复调用安全(已删的行再删是 no-op),便于 Edge Function 在 auth 删除失败后重试。
--
-- 只增不改、可重复执行。在 Supabase SQL Editor 执行一次即可。

-- ════════════════════════════════════════════════════════════════════
-- delete_my_account():删除调用者本人的全部个人内容 + 匿名化用量统计
-- ════════════════════════════════════════════════════════════════════
-- 顺序(从叶到根,无论各表是否已配 ON DELETE CASCADE 都安全):
--   1) llm_usage 匿名化:保留成本统计,去掉身份关联(不删行,只置 user_id = null)
--   2) 删个人内容:content_reports / feedback / questions / learning_events
--   3) 删空间内容:units / phases / space_profiles(按 space 归属)→ spaces
--   4) 删本人邀请码(invite_codes,旧内测模型遗留表;若不存在则跳过)
--   5) 删 app_users 行(memory「关于我记忆」随该行一并删除)
-- auth.users 的删除不在此函数(需 service role),由 Edge Function 收尾。
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;

  -- 1) 匿名化用量(成本统计保留、身份去关联)。
  update public.llm_usage set user_id = null where user_id = v_uid;

  -- 2) 个人内容(直接挂 user_id / reporter_id 的表)。
  delete from public.content_reports where reporter_id = v_uid;
  delete from public.feedback        where user_id = v_uid;
  delete from public.questions       where user_id = v_uid;
  delete from public.learning_events where user_id = v_uid;

  -- 3) 空间下的内容(按 space 归属,从叶到根),最后删空间本身。
  delete from public.units
   where space_id in (select id from public.spaces where user_id = v_uid);
  delete from public.phases
   where space_id in (select id from public.spaces where user_id = v_uid);
  delete from public.space_profiles
   where space_id in (select id from public.spaces where user_id = v_uid);
  delete from public.spaces where user_id = v_uid;

  -- 4) 旧内测模型遗留的邀请码表(开放验证版已不依赖;存在才删)。
  if to_regclass('public.invite_codes') is not null then
    execute 'delete from public.invite_codes where created_by = $1' using v_uid;
  end if;

  -- 5) 业务用户行(memory 关于我记忆随行删除)。
  delete from public.app_users where id = v_uid;
end;
$$;

-- 只允许已登录用户删自己(函数内固定取 auth.uid(),无参数,无法删他人)。
revoke all on function public.delete_my_account() from public;
grant execute on function public.delete_my_account() to authenticated;
