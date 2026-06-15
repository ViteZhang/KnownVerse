// 鉴权（Step 5 §7.3：正式登录闸门，替换此前的测试账号自动登录）。
import type { Session } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';

import { supabase } from '@/lib/supabase';

// ── 会话状态 hook（根布局据此决定显示登录页还是 App）──────────────────
export function useSession(): { session: Session | null; loading: boolean } {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      setLoading(false);
    });
    return () => subscription.unsubscribe();
  }, []);

  return { session, loading };
}

export type EnsureSessionResult =
  | { ok: true; email: string; error: null }
  | { ok: false; email: null; error: string };

/**
 * 取当前会话（数据读写前调用）。登录闸门保证进到 App 时已有会话;
 * 没有会话时返回 ok:false（理论上不会发生在 App 内）。
 */
export async function ensureTestSession(): Promise<EnsureSessionResult> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (session?.user) {
    return { ok: true, email: session.user.email ?? '(unknown)', error: null };
  }
  return { ok: false, email: null, error: 'NO_SESSION' };
}

function friendly(msg: string): string {
  if (/invalid login|credentials/i.test(msg)) return '邮箱或密码不对。';
  if (/email not confirmed/i.test(msg)) return '邮箱尚未确认。';
  return '登录失败,请稍后再试。';
}

// 老用户登录。
export async function signIn(
  email: string,
  password: string,
): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) return { ok: false, error: friendly(error.message) };
  return { ok: true, error: null };
}

// 邀请码激活：先调 redeem-invite 建号,成功后用同样的邮箱密码登录。
export async function redeemInvite(
  code: string,
  email: string,
  password: string,
): Promise<{ ok: boolean; error: string | null }> {
  try {
    const { data, error } = await supabase.functions.invoke('redeem-invite', {
      body: { code: code.trim(), email: email.trim().toLowerCase(), password },
    });
    if (error) {
      // 函数返回非 2xx 时,error.context 里有响应体。
      const body = await error.context?.json?.().catch(() => null);
      return { ok: false, error: body?.error ?? '激活失败,请稍后再试。' };
    }
    if (data?.ok) {
      return signIn(email, password);
    }
    return { ok: false, error: data?.error ?? '激活失败,请稍后再试。' };
  } catch {
    return { ok: false, error: '激活失败,请稍后再试。' };
  }
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut();
}
