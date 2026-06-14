// 调用 Edge Function ai-task 的客户端封装。
// 注：密钥都在服务端;这里只通过 supabase-js 调函数,
// invoke 会自动带上当前登录会话的 JWT。
import { Platform } from 'react-native';
import { fetch as expoFetch } from 'expo/fetch';

import { supabase } from '@/lib/supabase';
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
