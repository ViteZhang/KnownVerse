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
  memorySnippet: string;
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

  if (args.memorySnippet) {
    sys.push('', '[关于用户(跨空间稳定属性)]', args.memorySnippet);
  }
  if (args.profileSnippet) {
    sys.push('', '[学习者画像(本目标)]', args.profileSnippet);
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

// ── 用户级记忆(迭代 §5):跨空间,记关于「这个人」的稳定属性 ──────────────
// 用 service-role 直读/写 app_users.memory,函数内统一注入(关于人)+ space_profiles(关于目标)。

async function fetchOwnerUserId(spaceId: string): Promise<string | null> {
  if (!spaceId) return null;
  const rows = await sbRest(`spaces?select=user_id&id=eq.${spaceId}&limit=1`);
  return rows?.[0]?.user_id ?? null;
}

async function fetchUserMemoryByUserId(
  userId: string,
): Promise<Record<string, any> | null> {
  if (!userId) return null;
  const rows = await sbRest(`app_users?select=memory&id=eq.${userId}&limit=1`);
  return rows?.[0]?.memory ?? null;
}

async function fetchUserMemoryBySpace(
  spaceId: string,
): Promise<Record<string, any> | null> {
  const uid = await fetchOwnerUserId(spaceId);
  return uid ? fetchUserMemoryByUserId(uid) : null;
}

async function patchUserMemory(
  userId: string,
  memory: Record<string, unknown>,
): Promise<boolean> {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key || !userId) return false;
  try {
    const resp = await fetch(`${url}/rest/v1/app_users?id=eq.${userId}`, {
      method: 'PATCH',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({ memory }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

// 把 memory 拼成简短「关于用户」片段;空字段省略,不输出 "null"。
function buildMemorySnippet(m: Record<string, any> | null): string {
  if (!m || typeof m !== 'object') return '';
  const lines: string[] = [];
  if (m.profession) lines.push(`职业:${m.profession}`);
  if (m.background) lines.push(`背景:${m.background}`);
  const toStr = (v: unknown) =>
    Array.isArray(v) ? v.join('、') : v ? String(v) : '';
  const gp = m.general_preferences ?? {};
  const style = toStr(gp.style);
  const avoid = toStr(gp.avoid);
  if (style || avoid) {
    const parts = [style && `偏好 ${style}`, avoid && `避免 ${avoid}`].filter(Boolean);
    lines.push(`通用学习偏好:${parts.join(';')}`);
  }
  const notes = Array.isArray(m.notes) ? m.notes.filter(Boolean) : [];
  if (notes.length) lines.push(`备注:${notes.join(';')}`);
  return lines.join('\n');
}

// 合并新抽取的用户记忆到已有 memory(浅合并;notes/style/avoid 取去重并集)。
function mergeMemory(
  base: Record<string, any> | null,
  patch: Record<string, any> | null,
): Record<string, any> {
  const out: Record<string, any> = { ...(base ?? {}) };
  if (!patch || typeof patch !== 'object') return out;
  const uniq = (a: unknown, b: unknown) =>
    Array.from(
      new Set(
        [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])].filter(
          Boolean,
        ),
      ),
    );
  for (const [k, v] of Object.entries(patch)) {
    if (v == null || v === '') continue;
    if (k === 'notes') {
      out.notes = uniq(out.notes, v);
    } else if (k === 'general_preferences' && typeof v === 'object') {
      const prev = out.general_preferences ?? {};
      out.general_preferences = {
        ...prev,
        ...(v as any),
        style: uniq(prev.style, (v as any).style),
        avoid: uniq(prev.avoid, (v as any).avoid),
      };
    } else {
      out[k] = v;
    }
  }
  return out;
}

// 抽取「关于用户本人」的稳定属性(迭代 §5.3 生成)。
const EXTRACT_MEMORY_SYSTEM = [
  '从这次入学访谈里抽取关于「这个用户本人」的稳定属性(换个学习目标也依然成立的),',
  '用于让 AI 以后更懂他。只抽人本身的稳定信息,不要抽与某个具体学习目标绑定的内容。',
  '',
  '只在访谈里有明确依据时才写,没依据的字段省略或给空,绝不编造。',
  '只输出 JSON,不要任何额外文字:',
  '{',
  '  "background":"一句话职业/教育背景,如 8 年互联网产品经理、CS 本科",',
  '  "profession":"当前职业,如 产品经理",',
  '  "general_preferences":{"style":["通用学习风格,如 案例驱动"],"avoid":["通用忌讳,如 纯理论堆砌"]},',
  '  "language":"zh",',
  '  "notes":["其它稳定的小事实,如 偏好用已有工作经验类比"]',
  '}',
].join('\n');

const ALLOWED_BLOCK_TYPES = ['guide', 'goals', 'h2', 'h3', 'para', 'card'];

// 组装「知识职业型」单元生成提示词（施工 §3.1 + 模板规范 §5.3）。
function buildGenUnitMessages(args: {
  memorySnippet: string;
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

  if (args.memorySnippet) sys.push('', '[关于用户(跨空间稳定属性)]', args.memorySnippet);
  const snippet = buildProfileSnippet(args.profileStatic);
  if (snippet) sys.push('', '[学习者画像(本目标)]', snippet);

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

// ── Step 3：访谈 / 理解摘要 / 生成路径 ────────────────────────────────

// 把首段输入 + 对话历史拼成 chat messages（不含 system）。
function dialogueMessages(
  initialInput: string,
  history: any[],
): ChatMessage[] {
  const msgs: ChatMessage[] = [];
  if (initialInput) msgs.push({ role: 'user', content: initialInput });
  for (const h of Array.isArray(history) ? history : []) {
    const role: 'user' | 'assistant' = h?.role === 'ai' ? 'assistant' : 'user';
    const text = typeof h?.text === 'string' ? h.text : '';
    if (text) msgs.push({ role, content: text });
  }
  return msgs;
}

// 任务 A+B 合并：自适应追问 / 判断问够了没（依据《入学访谈》§4.2/§4.3）。
const INTERVIEW_SYSTEM = [
  '你正在对一位新用户做「入学访谈」,目的是收集制定专属学习方案所需的信息。',
  '你要在内部判断信息是否足够,然后:还不够就给出下一个最该问的问题;够了就结束。',
  '',
  '需要收集的五个槽位:',
  'S1 学习目标:学什么 + 学到什么程度(或期限)。可用标准:能回答“学成后能做到什么”。',
  'S2 起点水平:与目标相关的具体经历,或明确的零基础声明。',
  'S3 背景与动机:身份/职业 + 动机类别(职业/应试/兴趣/自我成长)。',
  'S4 可投入时间:每周大致时长。',
  'S5 学习偏好:深度/风格/忌讳;说不出也算完成(记“无明确偏好”)。',
  '',
  '提问规则:',
  '- 一次只问一个问题,顺着用户上一轮自然衔接,别机械按序;用户已带出的信息直接跳过。',
  '- S1、S2 值得追问到清晰(各最多追问 2 次);S4、S5 各最多问 1 轮,模糊也接受。',
  '- 把抽象问题具体化(不问“基础怎么样”,问“有没有做过/学过 ___”);可给选项但留开放空间。',
  '- 提问前至多一句话承接用户上一轮,然后直接提问。',
  '- 不输出任何学习建议/方案预告/知识讲解;不重复已问过的问题。',
  '',
  '每次回复前,先在内部依据【整段对话】给每个槽位判定状态:filled / partial / empty。',
  '硬性规则(必须遵守):',
  '- 若 S1、S2、S3、S4 都已 filled(S5 任意)→ 必须结束(status=done),不要再问。',
  '- 否则,只挑「优先级最高的、尚未 filled 的槽位」问一个问题。',
  '- 用户某段话里已经覆盖的槽位要标记 filled,绝不明知故问;也不要重复问已问过的问题。',
  '- 已经问满约 8 个问题,即使仍有缺口也直接结束(缺口留到确认页补)。',
  '',
  '只输出 JSON,不要任何额外文字。必须先给出 slots 评估,再给 status/question:',
  '{"slots":{"S1":"filled|partial|empty","S2":"...","S3":"...","S4":"...","S5":"..."},',
  ' "status":"ask|done",',
  ' "question":"<status=ask 时:至多一句承接 + 一个问题;status=done 时:一句收尾,如:好的,我已经了解得差不多了,先把我的理解整理给你确认>"}',
].join('\n');

// 任务 C:理解摘要(依据《入学访谈》§4.4 + 《档案数据结构》static)。
const SUMMARIZE_SYSTEM = [
  '把这次入学访谈的结果整理成「AI 对你的理解」,供用户确认。',
  '确认后它将成为该学习空间的初始档案,后续所有内容都基于它生成,请准确、具体,只用访谈里有依据的信息,不编造。',
  '',
  '写作要求:',
  '- 每个字段用第二人称、陈述句,具体到访谈里的原始细节',
  '  (好:“你有 8 年产品经理经验,熟悉需求分析和项目管理,但没接触过大模型”;差:“你有一定基础”)。',
  '- 推断性内容(学习类型/节奏/深度)放在 inferences,各自要站得住脚。',
  '- 访谈没覆盖的字段给 null 或空数组,不要编。',
  '- 取一个贴切的空间名 space_name(如“AI 产品经理转型”)。',
  '- 本版 learning_type 固定为 "knowledge_career"。',
  '',
  '只输出 JSON,符合以下结构:',
  '{',
  '  "space_name":"...",',
  '  "static":{',
  '    "goal":{"domain":"...","target_state":"...","deadline":null},',
  '    "baseline":{"summary":"..."},',
  '    "time":{"summary":"每周约 X 小时…"},',
  '    "preferences":{"style":["..."],"avoid":["..."]}',
  '  },',
  '  "inferences":{"learning_type":"knowledge_career","pace":"每周 2 个单元 · 约 12 周","depth_level":"intermediate"}',
  '}',
].join('\n');

// 任务:生成路径(依据《模板规范》§5.2 知识职业型路径模板）。
function buildGenPathMessages(
  profileStatic: Record<string, any> | null,
  memorySnippet: string,
): ChatMessage[] {
  const sys: string[] = [
    '你在为「学径」生成一条「知识职业型」的专属学习路径——只排阶段和单元的标题,不写正文。',
    '',
    '路径结构原则:',
    '- 按能力模型划分阶段:把职业目标拆成几项核心能力,每项能力对应一个阶段。',
    '- 单元在「概念理解」和「应用实操」之间交替,避免连续纯理论。',
    '- 每个阶段末设一个「综合应用单元」,用贴近真实工作的小项目串联本阶段所学。',
    '- 充分利用学习者的职业背景,让单元尽量贴合其真实工作场景。',
    '- 阶段数 / 单元数贴合其目标与可投入时间,不要套死;若有期限则按周推进。',
  ];

  if (memorySnippet) sys.push('', '[关于用户(跨空间稳定属性)]', memorySnippet);

  if (profileStatic) {
    const lines: string[] = [];
    const g = profileStatic.goal ?? {};
    if (g.target_state)
      lines.push(`学习目标:${g.target_state}${g.domain ? `(领域:${g.domain})` : ''}`);
    if (g.deadline) lines.push(`期限:${g.deadline}`);
    if (profileStatic.baseline?.summary)
      lines.push(`起点水平:${profileStatic.baseline.summary}`);
    const t = profileStatic.time?.summary ?? profileStatic.time_budget?.pattern;
    if (t) lines.push(`可投入时间:${t}`);
    const pref = profileStatic.preferences ?? {};
    const toStr = (v: unknown) =>
      Array.isArray(v) ? v.join('、') : v ? String(v) : '';
    const style = toStr(pref.style);
    const avoid = toStr(pref.avoid);
    if (style || avoid)
      lines.push(
        `讲解偏好:${[style && `偏好 ${style}`, avoid && `避免 ${avoid}`].filter(Boolean).join(';')}`,
      );
    if (profileStatic.depth_level) lines.push(`深度基调:${profileStatic.depth_level}`);
    if (lines.length) sys.push('', '[学习者画像]', ...lines);
  }

  sys.push(
    '',
    '只输出 JSON,不要任何额外文字:',
    '{"phases":[{"idx":1,"title":"阶段一 · <能力名>","units":[{"idx":1,"title":"<单元主题>"},{"idx":2,"title":"…"}]},{"idx":2,"title":"阶段二 · …","units":[…]}]}',
    '阶段 title 用「阶段N · 能力名」格式;单元 title 是具体可学的主题。',
  );

  return [{ role: 'system', content: sys.join('\n') }];
}

function parseJSONObject(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('模型未返回合法 JSON');
  }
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

        // 注入用户记忆(关于人)+ 学习者画像(关于本目标)。
        const profileStatic = await fetchProfileStatic(spaceId);
        const profileSnippet = buildProfileSnippet(profileStatic);
        const userMemory = await fetchUserMemoryBySpace(spaceId);
        const memorySnippet = buildMemorySnippet(userMemory);

        const messages = buildAskMessages({
          memorySnippet,
          profileSnippet,
          sectionContext,
          selectedText,
          question,
        });

        try {
          const answer = await callLLM({ tier: 'light', messages });
          // usedProfile/usedMemory 仅用于验证注入是否生效,不含敏感信息。
          return json({
            answer,
            usedProfile: Boolean(profileSnippet),
            usedMemory: Boolean(memorySnippet),
          });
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
          const userMemory = await fetchUserMemoryBySpace(spaceId);
          const memorySnippet = buildMemorySnippet(userMemory);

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
            memorySnippet,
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

      case 'interview_next': {
        try {
          // 注入用户记忆:新建空间时把已知背景作为已知信息,少问、别再问一遍(§5.3)。
          const memSnippet = buildMemorySnippet(
            await fetchUserMemoryByUserId(body?.userId ?? ''),
          );
          const sysContent = memSnippet
            ? `${INTERVIEW_SYSTEM}\n\n[已知该用户的稳定信息——视为已 filled,不要再问这些,可据此把问题问得更具体]\n${memSnippet}`
            : INTERVIEW_SYSTEM;
          const messages: ChatMessage[] = [
            { role: 'system', content: sysContent },
            ...dialogueMessages(body?.initialInput ?? '', body?.history ?? []),
          ];
          const raw = await callLLM({ tier: 'light', json: true, messages });
          const obj = parseJSONObject(raw);
          const status = obj?.status === 'done' ? 'done' : 'ask';
          return json({ status, question: obj?.question ?? '' });
        } catch (e) {
          console.error('[interview_next] 失败:', e);
          return json({ error: '访谈服务暂时不可用,请稍后再试。' }, 500);
        }
      }

      case 'summarize_understanding': {
        try {
          const memSnippet = buildMemorySnippet(
            await fetchUserMemoryByUserId(body?.userId ?? ''),
          );
          const sysContent = memSnippet
            ? `${SUMMARIZE_SYSTEM}\n\n[已知该用户的稳定信息,可用于补全画像,但仍只写访谈+这些信息里有依据的内容]\n${memSnippet}`
            : SUMMARIZE_SYSTEM;
          const messages: ChatMessage[] = [
            { role: 'system', content: sysContent },
            ...dialogueMessages(body?.initialInput ?? '', body?.history ?? []),
          ];
          const raw = await callLLM({ tier: 'strong', json: true, messages });
          const obj = parseJSONObject(raw);
          return json(obj);
        } catch (e) {
          console.error('[summarize_understanding] 失败:', e);
          return json({ error: '整理理解时出错,请稍后再试。' }, 500);
        }
      }

      // 抽取用户级记忆并合并写回 app_users.memory(迭代 §5.3)。
      // 入参:userId + initialInput + history(访谈对话)。客户端在访谈结束后调用。
      case 'extract_user_memory': {
        const userId: string = body?.userId ?? '';
        if (!userId) return json({ error: '缺少 userId' }, 400);
        try {
          const messages: ChatMessage[] = [
            { role: 'system', content: EXTRACT_MEMORY_SYSTEM },
            ...dialogueMessages(body?.initialInput ?? '', body?.history ?? []),
          ];
          const raw = await callLLM({ tier: 'light', json: true, messages });
          const extracted = parseJSONObject(raw);
          const base = await fetchUserMemoryByUserId(userId);
          const merged = mergeMemory(base, extracted);
          const ok = await patchUserMemory(userId, merged);
          return json({ ok, memory: merged });
        } catch (e) {
          console.error('[extract_user_memory] 失败:', e);
          // 抽取失败不该阻塞用户主流程,返回 200 + ok:false。
          return json({ ok: false, memory: null });
        }
      }

      case 'gen_path': {
        const spaceId: string = body?.spaceId ?? '';
        if (!spaceId) return json({ error: '缺少 spaceId' }, 400);
        try {
          const profileStatic = await fetchProfileStatic(spaceId);
          const userMemory = await fetchUserMemoryBySpace(spaceId);
          const memorySnippet = buildMemorySnippet(userMemory);
          const messages = buildGenPathMessages(profileStatic, memorySnippet);
          const raw = await callLLM({ tier: 'light', json: true, messages });
          const obj = parseJSONObject(raw);
          const phases = Array.isArray(obj?.phases) ? obj.phases : [];
          if (phases.length === 0) throw new Error('phases 为空');
          return json({
            phases,
            usedProfile: Boolean(profileStatic),
            usedMemory: Boolean(memorySnippet),
          });
        } catch (e) {
          console.error('[gen_path] 失败:', e);
          return json({ error: '生成路径失败,请稍后重试。' }, 500);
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
