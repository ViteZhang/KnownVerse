// 档案动态层归纳的客户端触发器(施工"第二优先二" §2.3)。
//
// 真正的归纳逻辑在 Edge Function ai-task 的 task='summarize_profile':
//   ① 代码重算计数(pace/progress/interaction_signals)
//   ② LLM 归纳语义字段(mastered_concepts/weak_points/preferred_depth)
//   ③ 合并写入 space_profiles.dynamic,按 learning_events.processed 幂等。
//
// 客户端只负责「在单元完成后点一下」,fire-and-forget:
// 归纳是后台异步任务,绝不阻塞用户交互,失败也只记日志(下次完成会再次触发,
// 且因幂等不会重复写)。
import { supabase } from '@/lib/supabase';

/**
 * 触发某 space 的档案归纳。尽力而为、不抛错、不等待结果。
 */
export async function triggerProfileSummarize(spaceId: string): Promise<void> {
  try {
    const { error } = await supabase.functions.invoke('ai-task', {
      body: { task: 'summarize_profile', spaceId },
    });
    if (error) {
      console.warn('[summarize_profile] 触发失败(将于下次完成重试):', error.message);
    }
  } catch (e) {
    console.warn('[summarize_profile] 触发异常:', e);
  }
}
