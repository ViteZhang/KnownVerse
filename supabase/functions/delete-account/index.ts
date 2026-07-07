// Edge Function: delete-account —— 应用内账号删除(Stage 2 §1)。
// 苹果 5.1.1(v) / 谷歌数据删除硬要求:支持注册的 App 必须在应用内能删除账号。
//
// 安全原则:删除全部在服务端完成,客户端只发起。
// 流程:
//   1) 用调用者自己的 JWT 确认身份(取 auth.uid());
//   2) 以「用户身份」调 RPC delete_my_account() —— 在单事务里原子清理个人数据
//      + 匿名化 llm_usage(成功或全回滚,不会删一半);
//   3) 以 service role 调 auth.admin.deleteUser() 删认证用户(客户端拿不到 service key)。
//   任一步失败即返回错误;数据清理是原子的,auth 删除若失败可安全重试(RPC 幂等)。
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    // 调用者必须带 Authorization(登录会话 JWT)。
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return json({ error: '未登录。' }, 401);
    }

    // 1) 用调用者 JWT 建「用户身份」客户端,确认是本人并拿 uid。
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user }, error: uErr } = await userClient.auth.getUser();
    if (uErr || !user) return json({ error: '登录状态已失效,请重新登录。' }, 401);
    const uid = user.id;

    // 2) 原子清理个人数据 + 匿名化用量(以用户身份调,函数内取 auth.uid())。
    const { error: rpcErr } = await userClient.rpc('delete_my_account');
    if (rpcErr) {
      console.error('[delete-account] 数据清理失败:', rpcErr);
      return json({ error: '删除失败,请稍后再试。' }, 500);
    }

    // 3) service role 删认证用户。
    const admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error: delErr } = await admin.auth.admin.deleteUser(uid);
    if (delErr) {
      console.error('[delete-account] 认证用户删除失败:', delErr);
      // 数据已清理但认证用户还在 —— 返回错误,客户端可重试(RPC 幂等)。
      return json({ error: '删除未完成,请重试一次。' }, 500);
    }

    return json({ ok: true });
  } catch (err) {
    console.error('[delete-account] 异常:', err);
    return json({ error: '服务异常,请稍后再试。' }, 500);
  }
});
