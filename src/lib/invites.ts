// 邀请码读取（Step 5 §7.4）。RLS invite_codes_select_own 保证只读自己创建的码。
import { supabase } from '@/lib/supabase';

export type InviteCode = {
  code: string;
  active: boolean;
  used_by: string | null;
};

export async function fetchMyInvites(): Promise<{
  codes: InviteCode[];
  remaining: number;
  error: string | null;
}> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.user) return { codes: [], remaining: 0, error: '未登录' };

  const { data, error } = await supabase
    .from('invite_codes')
    .select('code, active, used_by')
    .eq('created_by', session.user.id)
    .order('code');
  if (error) return { codes: [], remaining: 0, error: error.message };

  const codes = (data ?? []) as InviteCode[];
  const remaining = codes.filter((c) => c.active && !c.used_by).length;
  return { codes, remaining, error: null };
}
