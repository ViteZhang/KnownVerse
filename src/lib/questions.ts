// 提问记录写入（施工 §1.1 / §2.6）。
// questions 表：user_id(=auth.uid) / space_id / unit_id / selected_text / question / answer。
// RLS：user_id = auth.uid()，所以插入时必须带上当前用户 id（WITH CHECK）。
import { supabase } from '@/lib/supabase';
import { logLearningEvent, summarizeForLedger } from '@/lib/events';

export type SaveQuestionInput = {
  spaceId: string;
  unitId: string;
  selectedText: string;
  question: string;
  answer: string;
};

export type SaveResult = { ok: boolean; error: string | null; id?: string | null };

/**
 * 把一条问答写入 questions。
 * 设计（施工 §2.6）：写库失败不阻塞用户——调用方拿到回答即展示，
 * 这里失败只做「静默重试一次 + 记日志」。
 */
export async function saveQuestion(input: SaveQuestionInput): Promise<SaveResult> {
  // 本地读会话拿 user_id（不发网络请求）。
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.user) {
    console.warn('[questions] 无登录会话，跳过写入。');
    return { ok: false, error: 'NO_SESSION' };
  }

  const row = {
    user_id: session.user.id,
    space_id: input.spaceId,
    unit_id: input.unitId,
    selected_text: input.selectedText,
    question: input.question,
    answer: input.answer,
  };

  const attempt = () =>
    supabase.from('questions').insert(row).select('id').single();

  let { data, error } = await attempt();
  if (error) {
    // 静默重试一次
    ({ data, error } = await attempt());
  }

  if (error) {
    console.warn('[questions] 写入失败（已重试一次）:', error.message);
    return { ok: false, error: error.message };
  }

  // 提问底账(尽力而为,§2.1)。payload 记 questionId + 语义线索,answer 存摘要。
  // 提问本身不触发归纳(只写底账+计数),归纳在「单元完成」时合并消费(§2.3)。
  void logLearningEvent('question_asked', input.spaceId, {
    unitId: input.unitId,
    questionId: data?.id ?? null,
    selected_text: summarizeForLedger(input.selectedText, 200),
    question: input.question,
    answer: summarizeForLedger(input.answer),
  });

  return { ok: true, error: null, id: (data?.id as string) ?? null };
}

// ── 提问记录读取（施工 §4）────────────────────────────────────────────
export type QuestionRecord = {
  id: string;
  selected_text: string;
  question: string;
  answer: string;
  created_at: string;
  unit_id: string;
  unit_title: string | null;
};

export type FetchQuestionsResult = {
  rows: QuestionRecord[];
  error: string | null;
};

/**
 * 读取某 space 的全部提问，按时间倒序；联表取所属单元标题。
 * 查询带 space_id 过滤；RLS（user_id = auth.uid()）兜底只返回本人记录。
 */
export async function fetchQuestions(
  spaceId: string,
): Promise<FetchQuestionsResult> {
  const { data, error } = await supabase
    .from('questions')
    .select(
      'id, selected_text, question, answer, created_at, unit_id, units(title)',
    )
    .eq('space_id', spaceId)
    .order('created_at', { ascending: false });

  if (error) {
    return { rows: [], error: error.message };
  }

  const rows: QuestionRecord[] = (data ?? []).map((r: any) => ({
    id: r.id,
    selected_text: r.selected_text,
    question: r.question,
    answer: r.answer,
    created_at: r.created_at,
    unit_id: r.unit_id,
    // units 是被嵌入的关联对象（一对一），取其 title。
    unit_title: r.units?.title ?? null,
  }));

  return { rows, error: null };
}
