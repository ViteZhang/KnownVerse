// 鉴权(开放验证版 Stage1 §5/§6:开放注册 + 邮箱兜底登录;OAuth 待控制台配好再接)。
import type { Session } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';

import { supabase } from '@/lib/supabase';

// ── 会话状态 hook（根布局据此决定显示登录页还是 App）──────────────────
// 注:登录后「应用暂存邀请码」(§6.2)放在首页 reload 里做——首页是任何登录方式
// (邮箱/确认后登录/未来 OAuth 回跳)的统一落地点,也方便就地给「已解锁」轻提示。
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
  if (/email not confirmed/i.test(msg)) return '邮箱尚未确认,请查收确认邮件。';
  return '登录失败,请稍后再试。';
}

// 邮箱登录(老用户 + 邮箱兜底)。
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

// 邮箱注册(开放注册,§5/§6)。Supabase OAuth 直接建号;handle_new_user 触发器
// 自动给 base_space_quota=2 + referral_code,无需再走 redeem-invite。
// needConfirm:项目开了「邮箱确认」时 signUp 不返回 session,需用 6 位验证码确认(见 verifySignupOtp)。
// 前提:Supabase「Confirm signup」邮件模板需含 {{ .Token }} 以发出 6 位验证码。
export async function signUpWithEmail(
  email: string,
  password: string,
): Promise<{ ok: boolean; needConfirm: boolean; error: string | null }> {
  const { data, error } = await supabase.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) {
    const msg = error.message ?? '';
    const friendlyMsg = /registered|exists|already/i.test(msg)
      ? '该邮箱已注册,请直接登录。'
      : /password/i.test(msg)
        ? '密码至少 6 位。'
        : '注册失败,请稍后再试。';
    return { ok: false, needConfirm: false, error: friendlyMsg };
  }
  return { ok: true, needConfirm: !data.session, error: null };
}

function friendlyOtp(msg: string): string {
  if (/expired|invalid|token/i.test(msg)) return '验证码不对或已过期,请重试或重发。';
  return '验证失败,请稍后再试。';
}

// 校验注册邮件里的 6 位验证码(OTP)。成功即确认邮箱 + 直接登录(返回会话)。
export async function verifySignupOtp(
  email: string,
  token: string,
): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.auth.verifyOtp({
    email: email.trim().toLowerCase(),
    token: token.trim(),
    type: 'signup',
  });
  if (error) return { ok: false, error: friendlyOtp(error.message) };
  return { ok: true, error: null };
}

// 重发注册验证码。
export async function resendSignupOtp(
  email: string,
): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
  });
  if (error) {
    const msg = error.message ?? '';
    // 触发频控时给出可读提示。
    const friendlyMsg = /rate|seconds|too many/i.test(msg)
      ? '发送太频繁,请稍候再试。'
      : '验证码发送失败,请稍后再试。';
    return { ok: false, error: friendlyMsg };
  }
  return { ok: true, error: null };
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut();
}
