// Step 0 临时鉴权：用一个测试账号通过 Supabase Auth 登录，
// 拿到真实会话后，App 的读写就能正常走 RLS（auth.uid() 有值）。
//
// ⚠️ 这是过渡手段：Step 5 会做正式登录页，到时删掉这里的写死测试账号逻辑。
import { supabase } from '@/lib/supabase';

const testEmail = process.env.EXPO_PUBLIC_TEST_EMAIL ?? '';
const testPassword = process.env.EXPO_PUBLIC_TEST_PASSWORD ?? '';

/** .env 是否填了测试账号。 */
export const hasTestCredentials =
  testEmail.length > 0 && testPassword.length > 0;

export type EnsureSessionResult =
  | { ok: true; email: string; error: null }
  | { ok: false; email: null; error: 'NO_CREDENTIALS' | string };

/**
 * 确保当前有登录会话：
 * - 已登录 → 直接返回（会话由 AsyncStorage 持久化，重启 App 仍在）。
 * - 未登录 → 用 .env 里的测试账号密码登录。
 */
export async function ensureTestSession(): Promise<EnsureSessionResult> {
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (session?.user) {
    return { ok: true, email: session.user.email ?? '(unknown)', error: null };
  }

  if (!hasTestCredentials) {
    return { ok: false, email: null, error: 'NO_CREDENTIALS' };
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: testEmail,
    password: testPassword,
  });

  if (error) {
    return { ok: false, email: null, error: error.message };
  }

  return {
    ok: true,
    email: data.user?.email ?? testEmail,
    error: null,
  };
}
