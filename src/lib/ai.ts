// 调用 Edge Function ai-task 的客户端封装。
// 注：密钥都在服务端;这里只通过 supabase-js 调函数,
// invoke 会自动带上当前登录会话的 JWT。
import { supabase } from '@/lib/supabase';

export type AskParams = {
  spaceId: string;
  unitId: string;
  selectedText: string;
  sectionContext: string;
  question: string;
};

export type AskResult =
  | { answer: string; error: null }
  | { answer: null; error: string };

const FRIENDLY_FALLBACK = 'AI 暂时没能回答，请稍后再试。';

/** 问 AI(task='ask')。返回 Markdown 文本或友好错误文案。 */
export async function askAI(params: AskParams): Promise<AskResult> {
  try {
    const { data, error } = await supabase.functions.invoke('ai-task', {
      body: { task: 'ask', ...params },
    });

    if (error) {
      // 网络/函数级错误:不把原始报错堆给用户。
      return { answer: null, error: FRIENDLY_FALLBACK };
    }
    if (data && typeof data.answer === 'string' && data.answer.trim()) {
      return { answer: data.answer, error: null };
    }
    return { answer: null, error: FRIENDLY_FALLBACK };
  } catch {
    return { answer: null, error: FRIENDLY_FALLBACK };
  }
}
