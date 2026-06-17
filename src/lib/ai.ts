// 调用 Edge Function ai-task 的客户端封装。
// 注：密钥都在服务端;这里只通过 supabase-js 调函数,
// invoke 会自动带上当前登录会话的 JWT。
import { Platform } from 'react-native';
import { fetch as expoFetch } from 'expo/fetch';

import { supabase } from '@/lib/supabase';
import { PathPhase } from '@/lib/spaces';
import { ContentBlock } from '@/lib/units';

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

// ── 入学访谈追问（task='interview_next', Step 3 §1.1）─────────────────
export type InterviewTurn = { role: 'ai' | 'user'; text: string };
export type InterviewResult =
  | { status: 'ask' | 'done'; question: string; error: null }
  | { status: null; question: ''; error: string };

const INTERVIEW_FALLBACK = '访谈服务暂时不可用，请稍后再试。';

async function currentUserId(): Promise<string | undefined> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user?.id;
}

export async function interviewNext(
  initialInput: string,
  history: InterviewTurn[],
): Promise<InterviewResult> {
  try {
    const userId = await currentUserId();
    const { data, error } = await supabase.functions.invoke('ai-task', {
      body: { task: 'interview_next', initialInput, history, userId },
    });
    if (error) return { status: null, question: '', error: INTERVIEW_FALLBACK };
    if (data && (data.status === 'ask' || data.status === 'done')) {
      return {
        status: data.status,
        question: typeof data.question === 'string' ? data.question : '',
        error: null,
      };
    }
    return { status: null, question: '', error: INTERVIEW_FALLBACK };
  } catch {
    return { status: null, question: '', error: INTERVIEW_FALLBACK };
  }
}

// ── 理解摘要（task='summarize_understanding', Step 3 §1.2）────────────
export type UnderstandingStatic = {
  goal: { domain?: string; target_state?: string; deadline?: string | null };
  baseline: { summary?: string };
  time: { summary?: string };
  preferences: { style?: string[]; avoid?: string[] };
};
export type Understanding = {
  space_name: string;
  static: UnderstandingStatic;
  inferences: { learning_type?: string; pace?: string; depth_level?: string };
};
export type SummarizeResult =
  | { data: Understanding; error: null }
  | { data: null; error: string };

const SUMMARIZE_FALLBACK = '整理理解时出错，请稍后再试。';

export async function summarizeUnderstanding(
  initialInput: string,
  history: InterviewTurn[],
): Promise<SummarizeResult> {
  try {
    const userId = await currentUserId();
    const { data, error } = await supabase.functions.invoke('ai-task', {
      body: { task: 'summarize_understanding', initialInput, history, userId },
    });
    if (error) return { data: null, error: SUMMARIZE_FALLBACK };
    if (data && data.static) return { data: data as Understanding, error: null };
    return { data: null, error: SUMMARIZE_FALLBACK };
  } catch {
    return { data: null, error: SUMMARIZE_FALLBACK };
  }
}

// ── 抽取用户级记忆（task='extract_user_memory', 迭代 §5.3）──────────────
// 访谈结束后顺手抽取「关于这个人」的稳定属性并合并写回。失败不阻塞主流程。
export async function extractUserMemory(
  initialInput: string,
  history: InterviewTurn[],
): Promise<void> {
  try {
    const userId = await currentUserId();
    if (!userId) return;
    await supabase.functions.invoke('ai-task', {
      body: { task: 'extract_user_memory', initialInput, history, userId },
    });
  } catch {
    // 静默失败:用户记忆是增强项,不该影响建空间主流程。
  }
}

// ── 生成学习路径（task='gen_path', Step 3 §1.3）──────────────────────
export type GenPathResult =
  | { phases: PathPhase[]; error: null }
  | { phases: null; error: string };

const GENPATH_FALLBACK = '生成路径失败，请稍后重试。';

export async function genPath(spaceId: string): Promise<GenPathResult> {
  try {
    const { data, error } = await supabase.functions.invoke('ai-task', {
      body: { task: 'gen_path', spaceId },
    });
    if (error) return { phases: null, error: GENPATH_FALLBACK };
    if (data && Array.isArray(data.phases) && data.phases.length > 0) {
      return { phases: data.phases as PathPhase[], error: null };
    }
    return { phases: null, error: GENPATH_FALLBACK };
  } catch {
    return { phases: null, error: GENPATH_FALLBACK };
  }
}

// ── 生成单元内容（task='gen_unit', 施工 Step 2 §3）────────────────────
export type GenUnitResult =
  | { content: ContentBlock[]; error: null }
  | { content: null; error: string };

const GEN_FALLBACK = '内容生成失败，请稍后重试。';

export async function genUnit(
  spaceId: string,
  unitId: string,
): Promise<GenUnitResult> {
  try {
    const { data, error } = await supabase.functions.invoke('ai-task', {
      body: { task: 'gen_unit', spaceId, unitId },
    });
    if (error) return { content: null, error: GEN_FALLBACK };
    if (data && Array.isArray(data.content) && data.content.length > 0) {
      return { content: data.content as ContentBlock[], error: null };
    }
    return { content: null, error: GEN_FALLBACK };
  } catch {
    return { content: null, error: GEN_FALLBACK };
  }
}

// ── 流式生成（Step 2 §6.6）────────────────────────────────────────────
// 直连函数 URL 读 NDJSON 流：Web 用标准 fetch，原生用 expo/fetch（支持流式 body）。
// 每收到一个块就回调 onBlock；返回收齐的块 + error（用于固化/兜底判断）。
export type GenStreamResult = { blocks: ContentBlock[]; error: string | null };

export async function genUnitStream(
  spaceId: string,
  unitId: string,
  onBlock: (block: ContentBlock) => void,
): Promise<GenStreamResult> {
  const blocks: ContentBlock[] = [];
  try {
    if (typeof TextDecoder === 'undefined') {
      // 无法解码 UTF-8 流 → 让调用方回退一次性生成。
      return { blocks, error: GEN_FALLBACK };
    }

    const {
      data: { session },
    } = await supabase.auth.getSession();
    const baseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
    const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
    const url = `${baseUrl}/functions/v1/ai-task`;

    const doFetch: typeof globalThis.fetch =
      Platform.OS === 'web' ? globalThis.fetch.bind(globalThis) : (expoFetch as any);

    const resp = await doFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey,
        ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify({ task: 'gen_unit', stream: true, spaceId, unitId }),
    });

    if (!resp.ok || !resp.body) return { blocks, error: GEN_FALLBACK };

    const reader = (resp.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buf = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj: any;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.block) {
          blocks.push(obj.block as ContentBlock);
          onBlock(obj.block as ContentBlock);
        } else if (obj.error) {
          return { blocks, error: obj.error };
        } else if (obj.done) {
          return { blocks, error: null };
        }
      }
    }
    // 流自然结束但没收到 done：有块算成功，无块算失败。
    return { blocks, error: blocks.length > 0 ? null : GEN_FALLBACK };
  } catch {
    return { blocks, error: GEN_FALLBACK };
  }
}
