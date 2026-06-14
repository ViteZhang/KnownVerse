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
  json?: boolean; // 需要 JSON 输出时置 true（结构化生成）
  stream?: boolean; // 本步先不流式，留接口
}): Promise<string> {
  const { messages, tier = 'light', json = false } = opts;

  const apiKey = Deno.env.get('OPENAI_API_KEY');
  if (!apiKey) {
    throw new Error('缺少 secret OPENAI_API_KEY（请用 supabase secrets set 设置）');
  }

  // JSON 输出：现用阿里云的 JSON 模式（response_format=json_object）。
  // 换 OpenAI 后这里可升级为严格 Structured Outputs（json_schema）——属适配层内部，业务不变。
  const body: Record<string, unknown> = {
    model: MODELS[tier],
    messages,
    stream: false,
  };
  if (json) {
    body.response_format = { type: 'json_object' };
  }

  const resp = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`LLM 调用失败 ${resp.status}: ${detail}`);
  }

  const data = await resp.json();
  return data?.choices?.[0]?.message?.content ?? '';
}

// 流式版 callLLM：逐段 yield 模型输出的文本增量（解析 OpenAI 兼容的 SSE）。
async function* streamLLM(opts: {
  messages: ChatMessage[];
  tier?: Tier;
  json?: boolean;
}): AsyncGenerator<string> {
  const { messages, tier = 'light', json = false } = opts;
  const apiKey = Deno.env.get('OPENAI_API_KEY');
  if (!apiKey) throw new Error('缺少 secret OPENAI_API_KEY');

  const body: Record<string, unknown> = {
    model: MODELS[tier],
    messages,
    stream: true,
  };
  if (json) body.response_format = { type: 'json_object' };

  const resp = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok || !resp.body) {
    const detail = resp.body ? await resp.text() : '';
    throw new Error(`LLM 流式调用失败 ${resp.status}: ${detail}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return;
      try {
        const j = JSON.parse(payload);
        const delta = j?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta) yield delta;
      } catch {
        // 不完整的 SSE 片段，忽略
      }
    }
  }
}

// 增量块提取器：喂入文本增量，吐出 content 数组里「已闭合」的块对象。
// 用括号深度状态机扫描 {"content":[ {…},{…} ]}，每当一个数组元素对象闭合即产出。
function makeBlockExtractor() {
  let buf = '';
  let i = 0;
  let started = false; // 已进入 content 数组
  let inObj = false;
  let depth = 0;
  let objStart = -1;
  let inStr = false;
  let esc = false;
  let finished = false;

  return function push(chunk: string): any[] {
    buf += chunk;
    const out: any[] = [];
    if (finished) return out;

    if (!started) {
      const a = buf.indexOf('[');
      if (a < 0) return out;
      started = true;
      i = a + 1;
    }

    for (; i < buf.length; i++) {
      const ch = buf[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (!inObj) {
        if (ch === '{') {
          inObj = true;
          depth = 1;
          objStart = i;
        } else if (ch === ']') {
          finished = true;
          break;
        }
      } else {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            const sub = buf.slice(objStart, i + 1);
            try {
              out.push(JSON.parse(sub));
            } catch {
              // 该对象暂不可解析（不应发生，因已闭合），跳过
            }
            inObj = false;
            objStart = -1;
          }
        }
      }
    }
    return out;
  };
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

// ── gen_unit：生成单元内容（施工 §3 / 知识职业型模板 §5.3）──────────────

// 通用 service-role REST 读取（绕过 RLS，函数内可信）。
async function sbRest(query: string): Promise<any[]> {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return [];
  try {
    const resp = await fetch(`${url}/rest/v1/${query}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!resp.ok) return [];
    return await resp.json();
  } catch {
    return [];
  }
}

const ALLOWED_BLOCK_TYPES = ['guide', 'goals', 'h2', 'h3', 'para', 'card'];

// 组装「知识职业型」单元生成提示词（施工 §3.1 + 模板规范 §5.3）。
function buildGenUnitMessages(args: {
  profileStatic: Record<string, any> | null;
  unitTitle: string;
  phaseTitle: string | null;
  prevUnitTitle: string | null;
}): ChatMessage[] {
  const sys: string[] = [
    '你在为「学径」学习工具生成一个"知识职业型"学习单元的内容。',
    '学习者带着明确的职业目标来学,内容必须能落地到他的实际工作,不是泛泛科普。',
    '',
    '生成要求:',
    '- 紧扣本单元主题,承接上一单元,服务于学习者的总目标',
    '- 按学习者的水平和偏好来写;能用他已有的经验/职业背景类比就类比(以旧知带新知)',
    '- 主体结构依次覆盖:① 概念与原理(是什么、为什么重要、在职业场景里解决什么问题)' +
      '② 真实案例/应用场景(贴合其背景行业)③ 可直接用于工作的方法/框架/工具' +
      '④ 一个可动手的实操作业(产出物贴近真实工作交付物,如写一段 PRD、做一次分析)',
    '- 关键处用一个类比卡片(card)收束;每个正文段落(para)自成一个可被追问的单位',
    '- 语言简洁、有阅读感,不堆砌;涉及快速变化的信息(工具/数据)提示用户核实,不编造',
  ];

  const snippet = buildProfileSnippet(args.profileStatic);
  if (snippet) sys.push('', '[学习者画像]', snippet);

  const pos: string[] = [];
  if (args.phaseTitle) pos.push(`所属阶段:${args.phaseTitle}`);
  if (args.prevUnitTitle) pos.push(`上一单元:${args.prevUnitTitle}`);
  pos.push(`本单元标题:${args.unitTitle}`);
  sys.push('', '[本单元在路径中的位置]', ...pos);

  // 严格约束输出 JSON 结构（JSON 模式 + 文字 schema；务必出现 "json" 一词）。
  sys.push(
    '',
    '[输出格式]',
    '只输出一个 JSON 对象,形如 {"content": [ ...blocks ]}。',
    'content 是块数组,按顺序为:',
    '1) 恰好一个 {"type":"guide","text":"2-3 句导引:这单元学什么、为什么重要、和上单元的关系"}',
    '2) 恰好一个 {"type":"goals","items":["学完能…①","学完能…②","学完能…③"]}（3-5 条）',
    '3) 之后若干小节,每节一个 {"type":"h2","text":"小节标题"} 后接一个或多个' +
      ' {"type":"para","text":"正文段落"};关键处可插 {"type":"card","text":"类比/要点"}',
    'type 只能是 guide|goals|h2|para|card。除 goals 用 items(字符串数组)外,其余块用 text(字符串)。',
    '不要输出 JSON 以外的任何文字。',
  );

  return [
    { role: 'system', content: sys.join('\n') },
    {
      role: 'user',
      content: '请生成本单元的内容,严格按上述 JSON 结构输出（块数组）。',
    },
  ];
}

// 解析 + 校验模型返回的块数组。
function parseBlocks(raw: string): any[] {
  let obj: any;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error('模型未返回合法 JSON');
  }
  const arr = Array.isArray(obj) ? obj : obj?.content;
  if (!Array.isArray(arr)) throw new Error('JSON 中缺少 content 数组');

  const blocks = arr.filter(
    (b) => b && typeof b.type === 'string' && ALLOWED_BLOCK_TYPES.includes(b.type),
  );
  if (blocks.length === 0) throw new Error('content 数组为空或全是非法块');
  return blocks;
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

      case 'gen_unit': {
        // 入参（施工 §3）。
        const spaceId: string = body?.spaceId ?? '';
        const unitId: string = body?.unitId ?? '';
        if (!spaceId || !unitId) {
          return json({ error: '缺少 spaceId 或 unitId' }, 400);
        }

        try {
          // 1) service-role 读单元 / 画像 / 路径位置。
          const unitRows = await sbRest(
            `units?select=id,title,idx,phase_id,space_id&id=eq.${unitId}&limit=1`,
          );
          const unit = unitRows[0];
          if (!unit) return json({ error: '未找到该单元' }, 404);

          const profileStatic = await fetchProfileStatic(spaceId);

          let phaseTitle: string | null = null;
          let prevUnitTitle: string | null = null;
          if (unit.phase_id) {
            const phaseRows = await sbRest(
              `phases?select=title&id=eq.${unit.phase_id}&limit=1`,
            );
            phaseTitle = phaseRows[0]?.title ?? null;
            if (typeof unit.idx === 'number') {
              const prevRows = await sbRest(
                `units?select=title,idx&phase_id=eq.${unit.phase_id}&idx=lt.${unit.idx}&order=idx.desc&limit=1`,
              );
              prevUnitTitle = prevRows[0]?.title ?? null;
            }
          }

          // 2) 组装提示词。
          const messages = buildGenUnitMessages({
            profileStatic,
            unitTitle: unit.title ?? '(未命名单元)',
            phaseTitle,
            prevUnitTitle,
          });

          // 2a) 流式（§6.6）：边收 token 边增量解析块，以 NDJSON 逐块推给客户端。
          if (body?.stream === true) {
            const extract = makeBlockExtractor();
            const stream = new ReadableStream({
              async start(controller) {
                const enc = new TextEncoder();
                try {
                  for await (const delta of streamLLM({
                    tier: 'strong',
                    json: true,
                    messages,
                  })) {
                    for (const b of extract(delta)) {
                      if (
                        b &&
                        typeof b.type === 'string' &&
                        ALLOWED_BLOCK_TYPES.includes(b.type)
                      ) {
                        controller.enqueue(
                          enc.encode(JSON.stringify({ block: b }) + '\n'),
                        );
                      }
                    }
                  }
                  controller.enqueue(enc.encode(JSON.stringify({ done: true }) + '\n'));
                } catch (e) {
                  console.error('[gen_unit stream] 失败:', e);
                  controller.enqueue(
                    enc.encode(
                      JSON.stringify({ error: '内容生成失败,请稍后重试。' }) + '\n',
                    ),
                  );
                } finally {
                  controller.close();
                }
              },
            });
            return new Response(stream, {
              headers: { ...CORS, 'Content-Type': 'application/x-ndjson' },
            });
          }

          // 2b) 非流式：一次性生成（保留为回退）。
          const raw = await callLLM({ tier: 'strong', json: true, messages });

          // 3) 解析校验块数组。
          const content = parseBlocks(raw);
          return json({ content, usedProfile: Boolean(profileStatic) });
        } catch (genErr) {
          console.error('[gen_unit] 失败:', genErr);
          return json(
            { error: '内容生成失败,请稍后重试。', ok: false },
            500,
          );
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
