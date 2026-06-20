// 学习事件底账(规范 §7.5 / §8、施工"第二优先二" §2.1)。
//
// learning_events 是「源数据」、dynamic 是「派生数据」:只要事件流水存好,
// 动态层永远能重算和升级。所以底账埋点优先级最高、先于一切归纳逻辑。
//
// 写入策略:尽力而为(best-effort)。底账失败绝不阻塞用户操作,只记日志。
// RLS:learning_events 行级安全要求 user_id = auth.uid(),插入必须带当前用户 id。
import { supabase } from '@/lib/supabase';

export type LearningEventType = 'unit_completed' | 'question_asked';

/**
 * 写一条学习事件底账。尽力而为,失败只 warn 不抛错。
 * @returns 是否写入成功(调用方一般无需关心)。
 */
export async function logLearningEvent(
  type: LearningEventType,
  spaceId: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.user) {
      console.warn(`[learning_events] 无登录会话,跳过 ${type}。`);
      return false;
    }
    const { error } = await supabase.from('learning_events').insert({
      user_id: session.user.id,
      space_id: spaceId,
      type,
      payload,
    });
    if (error) {
      console.warn(`[learning_events] ${type} 写入失败:`, error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.warn(`[learning_events] ${type} 异常:`, e);
    return false;
  }
}

/** 把长文压成底账摘要,控制 payload 体积(归纳只需要语义线索,不需要全文)。 */
export function summarizeForLedger(text: string | null | undefined, max = 280): string {
  const s = (text ?? '').trim();
  if (s.length <= max) return s;
  return s.slice(0, max) + '…';
}
