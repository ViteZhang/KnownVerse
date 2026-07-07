// 账号删除(Stage 2 §1)。客户端只发起;删除全部在 delete-account Edge Function 里
// 以服务端身份完成(原子清理个人数据 + 匿名化用量 + 删认证用户)。
import { signOut } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

export type DeleteAccountResult = { ok: boolean; error: string | null };

/**
 * 删除当前登录账号。成功后清空本地会话(根布局自动回到登录页)。
 * invoke 会自动带上当前会话 JWT,Edge Function 据此确认本人身份。
 */
export async function deleteAccount(): Promise<DeleteAccountResult> {
  try {
    const { data, error } = await supabase.functions.invoke('delete-account', {
      body: {},
    });
    if (error || !data?.ok) {
      return { ok: false, error: '删除失败,请稍后再试。' };
    }
    // 账号已删除:清掉本地会话(认证用户已不存在,刷新 token 也会失败)。
    await signOut();
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: '删除失败,请稍后再试。' };
  }
}
