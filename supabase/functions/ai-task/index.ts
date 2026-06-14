// Supabase Edge Function: ai-task
// 单一入口，按 body.task 路由（开工书 §4.1）。
// Step 1：把 task='ask' 升级为「带上下文注入的答疑」(施工提示词 §3/§3.1)。
//
// 关键纪律：
// - 厂商 API key 只放在 Edge Function secret，绝不进 App。
// - 所有大模型调用都封在 callLLM() 适配层里，换厂商/换模型只改一处。

// ╔══════════════════════════════════════════════════════════════════╗
// ║  🔧 换厂商 / 换模型，只改这一块（外加更新 secret 的「值」）        ║
// ║                                                                    ║
// ║  现在用：阿里云百炼 DashScope（OpenAI 兼容模式）                   ║
// ║  以后换 OpenAI：                                                    ║
// ║    1) BASE_URL 改成 https://api.openai.com/v1                       ║
// ║    2) MODELS 改成 OpenAI 的模型名（如 gpt-5.4-mini / gpt-5.4）      ║
// ║    3) 把 secret OPENAI_API_KEY 的「值」换成 OpenAI 的 key           ║
// ╚══════════════════════════════════════════════════════════════════╝

const BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
// 若你的百炼 key 是「新加坡/国际」区域，改用：
// const BASE_URL = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';

const MODELS = {
  light: 'qwen-turbo', // 便宜档：访谈 / 问 AI / 生成路径
  strong: 'qwen-plus', // 质量档：单元生成 / 理解摘要（本步用不到）
} as const;

type Tier = keyof typeof MODELS;
type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

// ── callLLM 适配层：业务逻辑只调它，不直接碰任何厂商 SDK ──────────────
async function callLLM(opts: {
  messages: ChatMessage[];
  tier?: Tier;
  stream?: boolean; // 本步先不流式，留接口
}): Promise<string> {
  const { messages, tier = 'light' } = opts;

  const apiKey = Deno.env.get('OPENAI_API_KEY');
  if (!apiKey) {
    throw new Error('缺少 secret OPENAI_API_KEY（请用 supabase secrets set 设置）');
  }

  const resp = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: MODELS[tier], messages, stream: false }),
  });

  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`LLM 调用失败 ${resp.status}: ${detail}`);
  }

  const data = await resp.json();
  return data?.choices?.[0]?.message?.content ?? '';
}

// ── 读学习档案 static（施工 §3.1）。用 service-role 直读，绕过 RLS ──────
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 由 Supabase 自动注入到函数环境，
// 无需手动设 secret。
// 注:Step 1 手测期不校验调用方是否拥有该 space;接入 App 并开启 verify_jwt 后
//    应补「校验 caller 拥有 spaceId」(Step 5 收口)。
async function fetchProfileStatic(
  spaceId: string,
): Promise<Record<string, unknown> | null> {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey || !spaceId) return null;

  try {
    const resp = await fetch(
      `${url}/rest/v1/space_profiles?select=static&space_id=eq.${spaceId}&limit=1`,
      { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
    );
    if (!resp.ok) return null;
    const rows = await resp.json();
    return rows?.[0]?.static ?? null;
  } catch {
    return null;
  }
}

// 把 static 拼成简短「学习者画像」片段；缺失的字段对应行省略，不输出 "null"。
function buildProfileSnippet(s: Record<string, any> | null): string {
  if (!s) return '';
  const lines: string[] = [];

  const target = s?.goal?.target_state;
  const domain = s?.goal?.domain;
  if (target) lines.push(`学习目标:${target}${domain ? `(领域:${domain})` : ''}`);
  else if (domain) lines.push(`领域:${domain}`);

  if (s?.baseline?.summary) lines.push(`起点水平:${s.baseline.summary}`);

  const toStr = (v: unknown) => (Array.isArray(v) ? v.join('、') : v ? String(v) : '');
  const style = toStr(s?.preferences?.style);
  const avoid = toStr(s?.preferences?.avoid);
  if (style || avoid) {
    const parts = [style && `偏好 ${style}`, avoid && `避免 ${avoid}`].filter(Boolean);
    lines.push(`讲解偏好:${parts.join(';')}`);
  }

  if (s?.depth_level) lines.push(`深度基调:${s.depth_level}`);

  return lines.join('\n');
}

// 组装提示词（施工 §3.1）。
function buildAskMessages(args: {
  profileSnippet: string;
  sectionContext: string;
  selectedText: string;
  question: string;
}): ChatMessage[] {
  const sys: string[] = [
    '你是「学径」学习工具里的答疑助手。用户正在学习,对正在读的某段内容有疑问。',
    '请基于用户的水平和正在学习的上下文,给出清晰、贴合其背景的解答。',
    '',
    '要求:',
    '- 紧扣选中的内容和问题作答,不跑题、不堆无关知识',
    '- 按用户的水平和偏好讲解,能用其已有经验类比则类比',
    '- 简洁直接,必要时举一个具体例子,不写成长篇大论',
    '- 涉及不确定的事实(具体数据、最新信息),诚实说明不确定,不要编造',
  ];

  if (args.profileSnippet) {
    sys.push('', '[学习者画像]', args.profileSnippet);
  }

  const ctx: string[] = [];
  if (args.sectionContext) ctx.push(`所在小节:${args.sectionContext}`);
  if (args.selectedText) ctx.push(`用户选中的段落:${args.selectedText}`);
  if (ctx.length) sys.push('', '[正在学习的上下文]', ...ctx);

  return [
    { role: 'system', content: sys.join('\n') },
    { role: 'user', content: args.question },
  ];
}

// ── HTTP 入口 ────────────────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const task: string = body?.task ?? 'ask';

    switch (task) {
      case 'ask': {
        // 入参(施工 §3)。本步可用写死 mock 测试,故都给了默认值。
        const spaceId: string = body?.spaceId ?? '';
        const selectedText: string =
          body?.selectedText ??
          'RAG 像是给模型配一个"随身资料库":回答前先去你的知识库里查相关内容,再带着这些材料作答。';
        const sectionContext: string =
          body?.sectionContext ??
          '本单元讲 RAG 与微调如何选型:RAG 像开卷考试(答题时翻书),微调像考前集训(把知识变成肌肉记忆)。';
        const question: string =
          typeof body?.question === 'string' && body.question.trim()
            ? body.question
            : '这个和微调到底有什么区别?能用我做产品的经验来理解吗?';

        // 注入学习者画像(灵魂所在)。
        const profileStatic = await fetchProfileStatic(spaceId);
        const profileSnippet = buildProfileSnippet(profileStatic);

        const messages = buildAskMessages({
          profileSnippet,
          sectionContext,
          selectedText,
          question,
        });

        try {
          const answer = await callLLM({ tier: 'light', messages });
          // usedProfile 仅用于本步验证「画像有没有真的注入」,不含敏感信息。
          return json({ answer, usedProfile: Boolean(profileSnippet) });
        } catch (llmErr) {
          // 友好文案给前端;真实报错只进函数日志(supabase functions logs)。
          console.error('[ask] callLLM 失败:', llmErr);
          return json({ answer: '抱歉,AI 暂时没能回答,请稍后再试。', ok: false });
        }
      }

      default:
        return json({ error: `未知 task: ${task}` }, 400);
    }
  } catch (err) {
    console.error('[ai-task] 未处理异常:', err);
    return json({ error: '服务异常,请稍后再试。' }, 500);
  }
});
