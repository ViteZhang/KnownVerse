// Edge Function: redeem-invite —— 邀请码激活 + 建号(服务端,Step 5 §2)。
// 安全原则:准入/核销/限额全部在服务端用 service role 完成,客户端只收集输入。
import { createClient } from 'npm:@supabase/supabase-js@2';

// ╔════════════════════════════════════════════════════════════╗
// ║  内测限制配置(集中一处;正式版放开就改这里)               ║
// ╚════════════════════════════════════════════════════════════╝
const INVITE_REQUIRED = true; // 是否需要邀请码(正式版置 false 即开放注册)
const ACTIVATION_CAP = 80; // 全局激活上限 N(《内测准入》§2.2)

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

function genCode(): string {
  // 形如 LX-7F3A9C
  const s = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `LX-${s}`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const code: string = (body?.code ?? '').trim();
    const email: string = (body?.email ?? '').trim().toLowerCase();
    const password: string = body?.password ?? '';

    if (!email || !password) return json({ error: '请填写邮箱和密码。' }, 400);
    if (password.length < 6) return json({ error: '密码至少 6 位。' }, 400);
    if (INVITE_REQUIRED && !code) return json({ error: '请填写邀请码。' }, 400);

    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // 1) 校验邀请码:存在、active、未被使用。
    let codeRow: any = null;
    if (INVITE_REQUIRED) {
      const { data } = await admin
        .from('invite_codes')
        .select('code, created_by, used_by, active, grants_quota')
        .eq('code', code)
        .maybeSingle();
      if (!data || data.active !== true || data.used_by) {
        return json({ error: '邀请码无效或已被使用。' }, 400);
      }
      codeRow = data;
    }

    // 2) 全局上限。
    const { count } = await admin
      .from('app_users')
      .select('id', { count: 'exact', head: true });
    if ((count ?? 0) >= ACTIVATION_CAP) {
      return json({ error: '内测名额已满,感谢关注。' }, 403);
    }

    // 3) 建号(直接确认邮箱,免邮件往返)。handle_new_user 触发器会建 app_users 行。
    const { data: created, error: cErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (cErr || !created?.user) {
      const msg = cErr?.message ?? '';
      const friendly = /registered|exists|already/i.test(msg)
        ? '该邮箱已注册,请直接登录。'
        : '创建账号失败,请稍后再试。';
      return json({ error: friendly }, 400);
    }
    const newUid = created.user.id;

    if (INVITE_REQUIRED) {
      // 4) 原子核销:仅当码仍 active 且未被使用时才能改成功(挡并发重复用码)。
      const claim = await admin
        .from('invite_codes')
        .update({ used_by: newUid, used_at: new Date().toISOString(), active: false })
        .eq('code', code)
        .eq('active', true)
        .is('used_by', null)
        .select('code');
      if (claim.error || !claim.data || claim.data.length === 0) {
        // 并发被别人抢用了 → 回滚刚建的账号。
        await admin.auth.admin.deleteUser(newUid).catch(() => {});
        return json({ error: '邀请码刚刚被使用,请换一个。' }, 409);
      }

      // 5) 设置该用户额度/种子标记/邀请关系。
      const grants: number = codeRow.grants_quota ?? 1;
      await admin
        .from('app_users')
        .update({
          invite_quota: grants,
          is_seed: grants >= 2,
          invited_by: codeRow.created_by,
        })
        .eq('id', newUid);

      // 6) 给新用户发放他自己的邀请码。
      if (grants > 0) {
        const rows = Array.from({ length: grants }, () => ({
          code: genCode(),
          created_by: newUid,
          grants_quota: 1,
        }));
        await admin.from('invite_codes').insert(rows);
      }
    }

    // 7) 成功。客户端随后用 email/password 登录。
    return json({ ok: true });
  } catch (err) {
    console.error('[redeem-invite] 异常:', err);
    return json({ error: '服务异常,请稍后再试。' }, 500);
  }
});
