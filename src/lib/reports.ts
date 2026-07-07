// AI 回答举报(Stage 2 §2)。登录用户对某条 AI 回答插入一条举报记录(只插自己的)。
// RLS:content_reports 只允许 reporter_id = auth.uid() 插入;reporter_id 由 DB 默认取 auth.uid()。
import { supabase } from '@/lib/supabase';

// 举报原因预设(与 §2.2 一致):不当 / 错误 / 冒犯 / 其他。
export const REPORT_REASONS = [
  { key: 'inappropriate', label: '内容不当' },
  { key: 'incorrect', label: '回答错误' },
  { key: 'offensive', label: '令人不适' },
  { key: 'other', label: '其他' },
] as const;

export type ReportReasonKey = (typeof REPORT_REASONS)[number]['key'];

export type SubmitReportInput = {
  questionId?: string | null; // 被举报回答的 questions.id;实时回答未落库时可空
  reason: ReportReasonKey;
  detail?: string;
};

export type SubmitReportResult = { ok: boolean; error: string | null };

/** 写入一条举报。失败不阻塞阅读体验(调用方仅作轻提示)。 */
export async function submitReport(
  input: SubmitReportInput,
): Promise<SubmitReportResult> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.user) return { ok: false, error: '请先登录。' };

  const { error } = await supabase.from('content_reports').insert({
    // reporter_id 交给 DB 默认(auth.uid());显式带上也满足 WITH CHECK。
    reporter_id: session.user.id,
    question_id: input.questionId ?? null,
    reason: input.reason,
    detail: input.detail?.trim() || null,
  });

  if (error) {
    console.warn('[content_reports] 举报写入失败:', error.message);
    return { ok: false, error: '举报提交失败,请稍后再试。' };
  }
  return { ok: true, error: null };
}
