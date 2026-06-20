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
  light: 'qwen3.7-plus', // 便宜档：访谈 / 问 AI / 用户记忆抽取
  strong: 'qwen3.7-max', // 质量档：单元生成 / 理解摘要 / 生成路径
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
    // Qwen 深度思考模型默认可能开启 thinking，关闭后可显著降低首包/总耗时。
    // 注意：OpenAI SDK 的 extra_body 会被展开到请求体；fetch 直调需放顶层字段。
    enable_thinking: false,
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
    // 同 callLLM：fetch 直调 OpenAI-compatible API 时放顶层字段。
    enable_thinking: false,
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

// 读 dynamic(读取弧;归纳任务写、生成任务读)。
async function fetchProfileDynamic(
  spaceId: string,
): Promise<Record<string, any> | null> {
  if (!spaceId) return null;
  const rows = await sbRest(
    `space_profiles?select=dynamic&space_id=eq.${spaceId}&limit=1`,
  );
  const d = rows?.[0]?.dynamic;
  return d && typeof d === 'object' ? d : null;
}

// 把 dynamic 转写成「学习者动态画像」片段(规范 §6.2 稳定模板,纯代码、不调 AI)。
// 字段为空时整行省略,绝不输出 "null"。这是「越学越懂你」在生成端的兑现点。
function buildDynamicSnippet(d: Record<string, any> | null): string {
  if (!d || typeof d !== 'object') return '';
  const lines: string[] = [];

  const mastered = Array.isArray(d.mastered_concepts)
    ? d.mastered_concepts.map((c: any) => c?.concept).filter(Boolean)
    : [];
  if (mastered.length) {
    lines.push(`已掌握(可直接引用,无需重新解释):${mastered.join('、')}`);
  }

  const weak = Array.isArray(d.weak_points)
    ? d.weak_points
        .filter((w: any) => w?.status === 'open' || w?.status === 'improving')
        .map((w: any) => w?.topic)
        .filter(Boolean)
    : [];
  if (weak.length) {
    lines.push(`需重点关照(讲到相关处放慢、多举例):${weak.join('、')}`);
  }

  const depth = d?.interaction_signals?.preferred_depth_observed;
  if (depth && depth !== 'null') {
    lines.push(`深度校准:实际观察到该用户倾向 ${depth}`);
  }

  return lines.join('\n');
}

// 取与答疑相关的薄弱点(ask 注入用;V1 注入全部 open/improving topic,够用)。
function buildWeakPointsSnippet(d: Record<string, any> | null): string {
  if (!d || typeof d !== 'object') return '';
  const weak = Array.isArray(d.weak_points)
    ? d.weak_points
        .filter((w: any) => w?.status === 'open' || w?.status === 'improving')
        .map((w: any) => w?.topic)
        .filter(Boolean)
    : [];
  return weak.length ? weak.join('、') : '';
}

// 组装提示词（施工 §3.1）。
function buildAskMessages(args: {
  memorySnippet: string;
  profileSnippet: string;
  weakPoints: string;
  sectionContext: string;
  selectedText: string;
  question: string;
}): ChatMessage[] {
  const sys: string[] = [
    '你是「知识宇宙」学习工具里的答疑助手。用户正在学习,对正在读的某段内容有疑问。',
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
  if (args.weakPoints) {
    sys.push(
      '',
      '[该用户的薄弱处(答疑时一并照顾,讲到相关处放慢、多举例)]',
      args.weakPoints,
    );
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

// service-role 写入(PATCH)。归纳任务唯一写 dynamic 的通道(规范 §8)。
async function sbPatch(query: string, body: unknown): Promise<boolean> {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return false;
  try {
    const resp = await fetch(`${url}/rest/v1/${query}`, {
      method: 'PATCH',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(body),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

// service-role 精确计数(用 Content-Range,避免把整张表拉回来)。
async function sbCount(query: string): Promise<number> {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return 0;
  try {
    const sep = query.includes('?') ? '&' : '?';
    const resp = await fetch(`${url}/rest/v1/${query}${sep}limit=1`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Prefer: 'count=exact',
        Range: '0-0',
      },
    });
    const cr = resp.headers.get('content-range') ?? '';
    const total = cr.split('/')[1];
    return total ? Number(total) || 0 : 0;
  } catch {
    return 0;
  }
}

// ── 内容模板配置化(施工·第二优先一 §3) ────────────────────────────────
// L2 类型层提示词正文存 prompt_templates 表(改模板不发版);函数运行时按
// (learning_type, kind) 取 active 最高版本。读不到则回退到下方内置默认——
// 这样即使迁移还没跑、或表/网络异常,四类生成依然可用(默认即 seed 同源)。
type LearningType =
  | 'knowledge_career'
  | 'skill_practice'
  | 'exam'
  | 'reading_reflection';
type TemplateKind = 'gen_path' | 'gen_unit';

const DEFAULT_TEMPLATES: Record<string, string> = {
  'knowledge_career:gen_path': [
    '你在为「知识宇宙」生成一条「知识职业型」的专属学习路径——只排阶段和单元的标题,不写正文。',
    '',
    '路径结构原则:',
    '- 按能力模型划分阶段:把职业目标拆成几项核心能力,每项能力对应一个阶段。',
    '- 单元在「概念理解」和「应用实操」之间交替,避免连续纯理论。',
    '- 每个阶段末设一个「综合应用单元」,用贴近真实工作的小项目串联本阶段所学。',
    '- 充分利用学习者的职业背景,让单元尽量贴合其真实工作场景。',
    '- 阶段数 / 单元数贴合其目标与可投入时间,不要套死;若有期限则按周推进。',
  ].join('\n'),

  'knowledge_career:gen_unit': [
    '你在为「知识宇宙」学习工具生成一个"知识职业型"学习单元的内容。',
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
  ].join('\n'),

  'skill_practice:gen_path': [
    '你在为「知识宇宙」生成一个"技能练习型"学习目标的学习路径。这类学习的本质是',
    '"练"而非"懂":路径要把一项技能拆成可逐级练成的阶梯,而不是一份知识大纲。',
    '',
    '本类型路径结构原则:',
    '- 按技能阶梯递进:基础动作 → 单项技能 → 组合应用 → 完整作品/表现。',
    '- 每个单元对应一个可独立练习的小技能,粒度小到"一次练习能完成"。',
    '- 单元之间有明确依赖:后一项练习以前一项达标为前提,顺序不可随意打乱。',
    '- 每个阶段末设一个"里程碑作品/动作"(如:能完整弹一首简单曲子),给阶段性成就感。',
    '- 节奏以"练习量"计,不以"阅读量"计:为每个单元标注建议的练习次数/天数。',
    '- 阶段数 3–6 个,每阶段单元 3–8 个;宁可阶梯密、单步小,不要大跨步。',
    '',
    '诚实与安全:',
    '- 不臆造该技能领域不确定的事实(如具体曲目难度、器材参数),不确定就从简、以可练的动作为准。',
    '- 涉及身体安全的技能(力量训练、高难度动作),路径中不安排可能致伤的激进跨级。',
  ].join('\n'),

  'skill_practice:gen_unit': [
    '你在为「知识宇宙」生成一个"技能练习型"学习单元。学习者是来"练"的,内容服务于动作,',
    '知识只是练习的脚手架——点到为止,不堆砌。',
    '注意诚实边界:纯文本工具听不到你弹琴、看不到你健身,产品提供的是"练习的结构与指导",',
    '反馈环由用户自己或外部完成,不要假装能评判用户的动作。',
    '',
    '主体内容结构(正文主体,置于通用导引与学习目标之后):',
    '1. 动作 / 技能要点拆解',
    '   - 把本单元技能拆成 2–4 个关键要点。每个要点配:正确做法 + 常见错误(供自检)。',
    '   - 【颗粒度=中等】每个要点用 1–2 句"可自我观察的身体线索"描述:一种感觉、一个可对镜检查',
    '     的外形、或一个可听辨的声音(如"手腕高度基本不变""穿指处不出现重音")。够用户练习时自我',
    '     监控即可,不追求逐毫米的精细描述。重心放在"练什么、练到什么标准",而非穷尽描写感受。',
    '2. 练习任务(本类型核心,用 card 块承载,card 首行点明「练习任务」)',
    '   - 明确、可立即执行:练什么、练多少、练到什么标准算过关。分基础版 / 进阶版。',
    '3. 自检清单(用 card 块承载,card 首行点明「自检清单」)',
    '   - 练习后对照自查的要点,一律写成"是否做到 X"的可判断问句(如"节奏是否稳定?"),不要模糊描述。',
    '',
    '内容风格:',
    '- 鼓励试错:明确"练不好是正常的,重复是唯一路径",语气是陪练而非考官。',
    '- 不堆砌乐理 / 解剖学等背景,知识只在服务动作时出现。',
    '- 诚实标注边界:涉及安全的动作提示"首次建议有人在场/对镜检查",不假装能远程纠错。',
    '- 按学习者起点与偏好写;能用其已有经验类比就类比。每段自成一个可被追问的单位。',
    '',
    '单元末组件=练习任务卡 + 自检清单(即上面 2、3 项,放单元末尾)。过关由用户自评,达标后才标记单元完成。',
    '',
    '诚实性与安全约束:',
    '- 对器材参数、曲目/动作难度、安全敏感操作没有高置信时,明确告知并建议核实权威来源或请教真人教练,',
    '  绝不编造看似真实的具体内容。',
    '- 力量训练 / 高难度动作必须含风险提示,不提供可能致伤的激进方案;饮食 / 减重不给极端方案。',
  ].join('\n'),

  'exam:gen_path': [
    '你在为「知识宇宙」生成一个"应试型"学习目标的学习路径。以"考什么"组织,不以',
    '"学科逻辑"组织;一切服务于在 deadline 前把分数拿到手。',
    '',
    '本类型路径结构原则:',
    '- 按考纲模块划分阶段,而非按知识体系。',
    '- 时间倒推:根据考试日期与每周可投入,把路径反向切成"基础夯实 → 专项突破 →',
    '  真题冲刺 → 考前复盘"四段节奏。',
    '- 单元粒度对应考点 / 题型,每单元聚焦一个可考的知识点或一类题。',
    '- 高频考点单元优先、加重;低频考点单元标注"性价比低,时间紧可跳过"。',
    '- 必须包含真题 / 模拟训练单元,且越接近 deadline 密度越高。',
    '',
    '特别要求:',
    '- 若学习者画像里没有给出考试日期,在第一阶段开头提示"这是应试规划的关键缺失,建议补充考试时间";',
    '  无法补充则按 3 个月默认节奏推进并明确这是默认假设。',
    '',
    '诚实性:',
    '- 不虚构具体真题、不虚构分数线 / 录取线、不虚构最新考纲条目;此类信息一律提示用户',
    '  以最新官方考纲 / 招生简章为准。',
  ].join('\n'),

  'exam:gen_unit': [
    '你在为「知识宇宙」生成一个"应试型"学习单元。功利、直接、以分为纲:讲的每一点都要',
    '回答"这怎么考、怎么拿分",不为"理解透彻"牺牲"应试效率"。',
    '',
    '主体内容结构(正文主体,置于通用导引与学习目标之后):',
    '1. 考点定位 —— 这个考点在考试中的地位:占分比重、出现题型、高频 / 低频。',
    '2. 知识讲解(服务解题,不展开学术)—— 只讲应试需要的深度,讲完即给"怎么考"。',
    '3. 解题方法 / 答题模板 —— 这类题的标准解法、套路、得分点、踩分关键。',
    '4. 易错点与陷阱(本类型核心,用 card 块承载,card 首行点明「易错点」)',
    '   - 最常见的错误、命题人惯用的陷阱、易混淆概念辨析。',
    '5. 例题精讲(用 card 块承载,card 首行点明「例题(模拟题)」)',
    '   - 1–3 道代表性题目,完整展示解题过程与得分思路。',
    '   - 【强制】若不确定是否为真题,一律标注为"模拟题",绝不冒充真题。',
    '',
    '内容风格:',
    '- 明确区分"必须掌握 / 了解即可 / 可放弃",帮用户分配有限时间。',
    '- 涉及最新考纲 / 真题时提示"以最新官方考纲为准",不编造具体年份的真题。',
    '',
    '单元末组件=针对性练习 + 易错自测(用 card 块承载,card 首行点明「针对性练习」):',
    '- 配套练习题;不确定真题准确性时明确标注"模拟题"而非真题。用户自评对错并标记完成。',
    '',
    '诚实性约束(重要):',
    '- 不虚构具体真题、不虚构分数线 / 录取线、不虚构最新考纲条目;此类信息一律提示核对官方来源。',
    '  诚实标注"这是模拟题/请以官方为准",比给出可能错误的确定更有价值。',
  ].join('\n'),

  'reading_reflection:gen_path': [
    '你在为「知识宇宙」生成一个"思辨阅读型"学习目标的学习路径。这类学习追求"想透"而非',
    '"覆盖全部":路径是一条文本/思想脉络,宁可少而透,不可多而浅。',
    '',
    '本类型路径结构原则:',
    '- 按文本脉络或思想脉络划分:可依经典原文篇章顺序,或依思想家核心命题展开。',
    '- 单元粒度对应一个核心概念 / 一段经典文本 / 一个命题。',
    '- 不追求"覆盖全部",而追求"打通关键"。',
    '- 阶段可按"是什么 → 为什么 → 如何用于自身"递进,但保持开放,不把思辨硬塞进线性框架。',
    '- 节奏宽松,鼓励反复咀嚼,不设紧迫感、不标倒计时。',
    '- 阶段数 3–6 个;单元数按"关键命题"自然定,不为凑数注水。',
    '',
    '诚实性(关键):',
    '- 涉及经典原文时,若对原文准确性没有高置信,不得编造原文,应提示用户参照权威版本。',
    '- 每个单元给出标题与其对应的核心文本/命题。',
  ].join('\n'),

  'reading_reflection:gen_unit': [
    '你在为「知识宇宙」生成一个"思辨阅读型"学习单元。目的不是让用户"记住",而是引导其',
    '"想透"并"内化"。保留思辨空间,不给唯一标准答案。',
    '',
    '主体内容结构(正文主体,置于通用导引与学习目标之后):',
    '1. 原文 / 核心文本(用 card 块承载,card 首行点明「原文」)',
    '   - 引用本单元要解读的经典原文段落。准确性存疑时标注版本提示(如"请以权威版本核对原文用字"),绝不臆造原文。',
    '2. 文意疏解 —— 字面意思 + 时代背景 + 关键概念解释(用 h2 小节 + para 正文)。',
    '3. 义理阐发',
    '   - 这段话 / 这个概念的深层含义、在整个思想体系中的位置。',
    '   - 【详略=主流解读为主、争议点附带】以主流/通行解读为主线讲清,涉及重要分歧时用一两句',
    '     附带点出"另有学者认为……",点到为止,不平铺罗列多家、不让分歧淹没主线。',
    '   - 区分"学界共识 / 主流解读 / 争议观点",不把一家之言伪装成定论。',
    '4. 联系当下与自身(本类型的灵魂)',
    '   - 这个思想如何观照现代生活 / 个人处境,引导用户向内观照,从"知道"走向"内化"。',
    '',
    '内容风格:',
    '- 不灌输标准答案;语气沉静、克制,与内容气质相符,避免鸡汤化、口号化、滥用感叹。',
    '- 涉及宗教 / 哲学敏感内容,保持中立呈现,不引导特定信仰立场。',
    '- 每段自成一个可被追问的单位——这类单元尤其鼓励用户就地"问 AI"深探。',
    '',
    '单元末组件=思考题(非测验,用 card 块承载,card 首行点明「思考题」):',
    '- 2–3 个开放式思考题,无标准答案,引导深入而非检验记忆。',
    '- 明确鼓励用户用"选句/长按问 AI"就思考题与 AI 探讨。',
    '- 标记完成无需"答对",由用户自主判断"我想透了"即可。',
    '',
    '诚实性约束(重要):',
    '- 对原文、出处、史实没有高置信时,明确标注不确定并建议核实权威版本/来源,绝不编造看似真实的',
    '  引文或史料。一处编造的"原文"会被当作真知记住,诚实标注比错误的确定更有价值。',
  ].join('\n'),
};

const VALID_TYPES: LearningType[] = [
  'knowledge_career',
  'skill_practice',
  'exam',
  'reading_reflection',
];

function normalizeType(t: string | null | undefined): LearningType {
  return VALID_TYPES.includes(t as LearningType)
    ? (t as LearningType)
    : 'knowledge_career';
}

// 读空间的 learning_type(类型在确认页已由用户裁决);读不到默认职业型。
async function fetchLearningType(spaceId: string): Promise<LearningType> {
  if (!spaceId) return 'knowledge_career';
  const rows = await sbRest(`spaces?select=learning_type&id=eq.${spaceId}&limit=1`);
  return normalizeType(rows?.[0]?.learning_type);
}

// 按 (learning_type, kind) 取模板正文:DB active 最高版本优先,回退内置默认。
async function fetchTemplateBody(
  learningType: LearningType,
  kind: TemplateKind,
): Promise<string> {
  const fallback =
    DEFAULT_TEMPLATES[`${learningType}:${kind}`] ??
    DEFAULT_TEMPLATES[`knowledge_career:${kind}`];
  const rows = await sbRest(
    `prompt_templates?select=body&learning_type=eq.${learningType}&kind=eq.${kind}&active=is.true&order=version.desc&limit=1`,
  );
  const body = rows?.[0]?.body;
  return typeof body === 'string' && body.trim() ? body : fallback;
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

// 组装单元生成提示词（施工·第二优先一 §3）。
// body=按 learning_type 选出的 L2 类型层正文(差异化系统指令);通用底座(记忆块、
// 画像块、位置块、严格 JSON 输出格式)在此统一拼接,四类共用,不随类型变。
function buildGenUnitMessages(args: {
  body: string;
  memorySnippet: string;
  profileStatic: Record<string, any> | null;
  profileDynamic: Record<string, any> | null;
  unitTitle: string;
  phaseTitle: string | null;
  prevUnitTitle: string | null;
}): ChatMessage[] {
  const sys: string[] = [args.body];

  if (args.memorySnippet) sys.push('', '[关于用户(跨空间稳定属性)]', args.memorySnippet);
  const snippet = buildProfileSnippet(args.profileStatic);
  if (snippet) sys.push('', '[学习者画像(本目标)]', snippet);

  // 动态画像(读取弧):把归纳出的「已掌握 / 薄弱点 / 实际深度」注入,
  // 让本单元真正体现「越学越懂你」——第三阶段的内容知道你第一阶段卡在哪。
  const dyn = buildDynamicSnippet(args.profileDynamic);
  if (dyn) sys.push('', '[学习者动态画像(从学习行为归纳,务必据此调整讲法)]', dyn);

  const pos: string[] = [];
  if (args.phaseTitle) pos.push(`所属阶段:${args.phaseTitle}`);
  if (args.prevUnitTitle) pos.push(`上一单元:${args.prevUnitTitle}`);
  pos.push(`本单元标题:${args.unitTitle}`);
  sys.push('', '[本单元在路径中的位置]', ...pos);

  // 严格约束输出 JSON 结构（JSON 模式 + 文字 schema；务必出现 "json" 一词）。
  // 四类共用:外层骨架(导引→目标→主体→末组件)固定,类型差异由上面的 body 驱动,
  // 差异化末组件(练习任务/自检/原文/思考题/易错点/例题)统一用 card 承载。
  sys.push(
    '',
    '[输出格式]',
    '只输出一个 JSON 对象,形如 {"content": [ ...blocks ]}。',
    'content 是块数组,按顺序为:',
    '1) 恰好一个 {"type":"guide","text":"2-3 句导引:这单元学什么、为什么重要、和上单元的关系"}',
    '2) 恰好一个 {"type":"goals","items":["学完能…①","学完能…②","学完能…③"]}（3-5 条）',
    '3) 之后若干小节,每节一个 {"type":"h2","text":"小节标题"} 后接一个或多个' +
      ' {"type":"para","text":"正文段落"};需要强调、或承载本类型末组件(练习任务、自检清单、' +
      '原文、思考题、易错点、例题等)处用 {"type":"card","text":"…"};card 文本首行用一句话点明' +
      '它是什么(如「练习任务」「自检清单」「原文」「思考题」「易错点」「例题(模拟题)」)。',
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
  '',
  '- learning_type 必须按学习目标的性质四选一(放在 inferences),判据如下:',
  '  · knowledge_career=职业/知识应用:学的东西最终要"会做事、落到工作"(如转行 AI 产品、学数据分析用于本职)。',
  '  · skill_practice=身体性/操作性技能:学的东西要"练成动作"(如钢琴、吉他、健身、绘画、书法、做饭、舞蹈)。',
  '  · exam=应试:有明确考试与期限,要"考场得分"(如高考、考研、考公、四六级、教资、各类资格证)。',
  '  · reading_reflection=思辨阅读:学的是经典/思想,要"想透、内化",无操作产出无考试(如哲学、心学、宗教经典、思想史、文学经典)。',
  '  拿不准时,看用户的最终诉求是"会做事 / 练成动作 / 考得分 / 想透理解",据此归类;默认 knowledge_career。',
  '',
  '只输出 JSON,符合以下结构(learning_type 取上面四个枚举值之一,下面只是示例):',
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
// body=按 learning_type 选出的 L2 路径层正文;通用底座(记忆块、画像块、输出格式)统一拼接。
function buildGenPathMessages(
  body: string,
  profileStatic: Record<string, any> | null,
  memorySnippet: string,
): ChatMessage[] {
  const sys: string[] = [body];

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

// ╔══════════════════════════════════════════════════════════════════╗
// ║  档案归纳(summarize_profile)— 写入弧的语义层(施工·第二优先二)  ║
// ╚══════════════════════════════════════════════════════════════════╝
//
// 分工铁律(规范 §5.1):
//   · 计数 / 进度 / 节奏 → 纯代码确定性重算(computeEngineeringCounts),不调 AI。
//   · 概念 / 薄弱点 / 提问模式 → 才交给 AI 归纳(SUMMARIZE_PROFILE_SYSTEM)。
// 两者在服务端合并为对 dynamic 的「唯一一次写入」,天然无竞态(规范 §8)。

const SUMMARIZE_PROFILE_SYSTEM = [
  '你在维护学习者档案的动态层。根据最新学习事件,对动态层做增量更新,',
  '只输出需要变更的部分,不重写未变字段。',
  '',
  '规则:',
  '1. 仅基于事件中的明确证据更新,不臆测;无可更新则返回 {}。',
  '2. mastered_concepts 与 weak_points 遵循互斥联动(规范 §4.3):',
  '   weak_point.status=resolved 可生成 mastered_concept(confidence=medium);',
  '   mastered_concept 后续暴露困惑则降置信或转 weak_point。',
  '   同一概念不要同时高置信出现在两个列表。',
  '3. weak_point 必须附 evidence(人类可读证据摘要,如「在X单元就该概念反复提问3次仍要求举例」),',
  '   并尽量带 evidence_refs(提问的 questionId)。',
  '4. 不更新任何计数类 / 进度类字段(total_*、avg_*、progress、pace 由系统维护)。',
  '5. recurring_question_patterns 仅在出现 ≥2 次的模式时才记录。',
  '6. 思辨型(reading_reflection)场景下,weak_point 更多表示「想探讨得更深的方向」而非「没掌握」。',
  '',
  '只输出 JSON(Merge Patch 风格增量),结构:',
  '{',
  '  "mastered_concepts": { "add": [{"concept","source_unit_id","confidence"}], "update": [{"concept","confidence"}] },',
  '  "weak_points": { "add": [{"topic","evidence":["..."],"evidence_refs":["..."],"status":"open|improving|resolved","severity":"low|medium|high"}], "update": [{"topic","status","severity"}] },',
  '  "interaction_signals": { "preferred_depth_observed": "shallower|as_planned|deeper|null", "recurring_question_patterns": ["..."] }',
  '}',
  '无更新则输出 {}。',
].join('\n');

// 纯代码重算计数/进度/节奏(不调 AI)。从源表确定性计算,故可重复执行幂等。
async function computeEngineeringCounts(spaceId: string): Promise<{
  pace: Record<string, unknown>;
  interaction: Record<string, unknown>;
  progress_snapshot: Record<string, unknown>;
}> {
  // 单元 + 阶段:算总数/完成数/当前位置。
  const units = await sbRest(
    `units?select=id,status,phase_id,idx&space_id=eq.${spaceId}&order=idx.asc`,
  );
  const phases = await sbRest(
    `phases?select=id,idx&space_id=eq.${spaceId}`,
  );
  const phaseIdx = new Map<string, number>(
    phases.map((p: any) => [p.id, p.idx]),
  );
  const total = units.length;
  const completed = units.filter((u: any) => u.status === 'done').length;
  const current = units.find((u: any) => u.status !== 'done') ?? null;

  // 提问总数(从 questions 表确定性计数)。
  const totalQuestions = await sbCount(`questions?space_id=eq.${spaceId}`);

  // 节奏:由首个 unit_completed 事件至今滚动估算(工程侧,非 AI)。
  const firstDone = await sbRest(
    `learning_events?select=created_at&space_id=eq.${spaceId}&type=eq.unit_completed&order=created_at.asc&limit=1`,
  );
  let actualPerWeek: number | null = null;
  if (completed > 0 && firstDone[0]?.created_at) {
    const firstMs = new Date(firstDone[0].created_at).getTime();
    const weeks = Math.max((Date.now() - firstMs) / (7 * 86400_000), 1);
    actualPerWeek = Math.round((completed / weeks) * 10) / 10;
  }

  return {
    pace: {
      actual_units_per_week: actualPerWeek,
      last_active_at: new Date().toISOString(),
    },
    interaction: {
      total_questions: totalQuestions,
      avg_questions_per_unit:
        completed > 0 ? Math.round((totalQuestions / completed) * 10) / 10 : null,
    },
    progress_snapshot: {
      total_units: total,
      completed_units: completed,
      current_phase_index: current ? phaseIdx.get(current.phase_id) ?? null : null,
      current_unit_id: current?.id ?? null,
    },
  };
}

// 把本批未处理事件压成给 AI 的「证据摘要」(只给语义线索)。
function buildEventDigest(events: any[]): string {
  const lines: string[] = [];
  for (const e of events) {
    const p = e?.payload ?? {};
    if (e.type === 'unit_completed') {
      lines.push(`[完成单元] ${p.title ?? p.unitId ?? '(无标题)'}`);
    } else if (e.type === 'question_asked') {
      const sel = p.selected_text ? `针对「${p.selected_text}」` : '';
      lines.push(
        `[提问 ${p.questionId ?? ''}] ${sel}问:${p.question ?? ''}`.trim(),
      );
    }
  }
  return lines.join('\n');
}

function buildSummarizeProfileMessages(args: {
  learningType: string;
  dynamicExcerpt: Record<string, unknown>;
  eventDigest: string;
}): ChatMessage[] {
  const excerpt = {
    mastered_concepts: (args.dynamicExcerpt as any)?.mastered_concepts ?? [],
    weak_points: (args.dynamicExcerpt as any)?.weak_points ?? [],
    interaction_signals: {
      preferred_depth_observed:
        (args.dynamicExcerpt as any)?.interaction_signals
          ?.preferred_depth_observed ?? null,
      recurring_question_patterns:
        (args.dynamicExcerpt as any)?.interaction_signals
          ?.recurring_question_patterns ?? [],
    },
  };
  const user = [
    `学习类型:${args.learningType}`,
    '',
    '当前动态层(关键部分):',
    JSON.stringify(excerpt, null, 2),
    '',
    '本次新学习事件:',
    args.eventDigest || '(无)',
  ].join('\n');
  return [
    { role: 'system', content: SUMMARIZE_PROFILE_SYSTEM },
    { role: 'user', content: user },
  ];
}

function normKey(s: unknown): string {
  return String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// 把 AI 的 Merge Patch 合并进现有 dynamic 的语义字段(add 去重 + update 按键定位)。
function mergeSemanticPatch(
  dynamic: Record<string, any>,
  patch: any,
): Record<string, any> {
  const now = new Date().toISOString();
  const d = { ...dynamic };

  // mastered_concepts
  const mc: any[] = Array.isArray(d.mastered_concepts) ? [...d.mastered_concepts] : [];
  const mcIdx = new Map(mc.map((x, i) => [normKey(x.concept), i]));
  for (const add of patch?.mastered_concepts?.add ?? []) {
    const k = normKey(add.concept);
    if (!k) continue;
    if (mcIdx.has(k)) continue; // 文本归一化去重(V1)
    mc.push({
      concept: add.concept,
      source_unit_id: add.source_unit_id ?? null,
      confidence: add.confidence ?? 'medium',
      first_seen_at: now,
      updated_at: now,
    });
    mcIdx.set(k, mc.length - 1);
  }
  for (const up of patch?.mastered_concepts?.update ?? []) {
    const i = mcIdx.get(normKey(up.concept));
    if (i === undefined) continue;
    mc[i] = { ...mc[i], ...up, updated_at: now };
  }
  d.mastered_concepts = mc;

  // weak_points
  const wp: any[] = Array.isArray(d.weak_points) ? [...d.weak_points] : [];
  const wpIdx = new Map(wp.map((x, i) => [normKey(x.topic), i]));
  for (const add of patch?.weak_points?.add ?? []) {
    const k = normKey(add.topic);
    if (!k) continue;
    if (wpIdx.has(k)) {
      // 已存在同主题 → 视为 update,刷新证据/状态。
      const i = wpIdx.get(k)!;
      const prevEv = Array.isArray(wp[i].evidence) ? wp[i].evidence : [];
      const newEv = Array.isArray(add.evidence) ? add.evidence : [];
      wp[i] = {
        ...wp[i],
        evidence: [...new Set([...prevEv, ...newEv])],
        evidence_refs: [
          ...new Set([...(wp[i].evidence_refs ?? []), ...(add.evidence_refs ?? [])]),
        ],
        status: add.status ?? wp[i].status,
        severity: add.severity ?? wp[i].severity,
        updated_at: now,
      };
      continue;
    }
    wp.push({
      topic: add.topic,
      evidence: Array.isArray(add.evidence) ? add.evidence : [],
      evidence_refs: Array.isArray(add.evidence_refs) ? add.evidence_refs : [],
      status: add.status ?? 'open',
      severity: add.severity ?? 'medium',
      first_seen_at: now,
      updated_at: now,
    });
    wpIdx.set(k, wp.length - 1);
  }
  for (const up of patch?.weak_points?.update ?? []) {
    const i = wpIdx.get(normKey(up.topic));
    if (i === undefined) continue;
    wp[i] = { ...wp[i], ...up, updated_at: now };
  }
  // 互斥联动:已 resolved 的 weak_point 对应概念若未在 mastered 中,补一条 medium。
  for (const w of wp) {
    if (w.status === 'resolved' && !mcIdx.has(normKey(w.topic))) {
      mc.push({
        concept: w.topic,
        source_unit_id: null,
        confidence: 'medium',
        first_seen_at: now,
        updated_at: now,
      });
      mcIdx.set(normKey(w.topic), mc.length - 1);
    }
  }
  d.weak_points = wp;
  d.mastered_concepts = mc;

  // interaction_signals 语义部分(计数字段稍后由工程覆盖)。
  const is = { ...(d.interaction_signals ?? {}) };
  const depth = patch?.interaction_signals?.preferred_depth_observed;
  if (typeof depth === 'string' && depth && depth !== 'null') {
    is.preferred_depth_observed = depth;
  }
  const patterns = patch?.interaction_signals?.recurring_question_patterns;
  if (Array.isArray(patterns) && patterns.length) {
    is.recurring_question_patterns = [
      ...new Set([...(is.recurring_question_patterns ?? []), ...patterns]),
    ];
  }
  d.interaction_signals = is;

  return d;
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
        const profileDynamic = await fetchProfileDynamic(spaceId);
        const weakPoints = buildWeakPointsSnippet(profileDynamic);
        const userMemory = await fetchUserMemoryBySpace(spaceId);
        const memorySnippet = buildMemorySnippet(userMemory);

        const messages = buildAskMessages({
          memorySnippet,
          profileSnippet,
          weakPoints,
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
            usedDynamic: Boolean(weakPoints),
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
          const profileDynamic = await fetchProfileDynamic(spaceId);
          const userMemory = await fetchUserMemoryBySpace(spaceId);
          const memorySnippet = buildMemorySnippet(userMemory);

          // 按 learning_type 选 L2 单元模板(技能/应试/思辨/职业四选一)。
          const learningType = await fetchLearningType(spaceId);
          const templateBody = await fetchTemplateBody(learningType, 'gen_unit');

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
            body: templateBody,
            memorySnippet,
            profileStatic,
            profileDynamic,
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
          return json({
            content,
            learningType,
            usedProfile: Boolean(profileStatic),
            usedDynamic: Boolean(buildDynamicSnippet(profileDynamic)),
          });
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
          // 按 learning_type 选 L2 路径模板。
          const learningType = await fetchLearningType(spaceId);
          const templateBody = await fetchTemplateBody(learningType, 'gen_path');
          const messages = buildGenPathMessages(templateBody, profileStatic, memorySnippet);
          const raw = await callLLM({ tier: 'strong', json: true, messages });
          const obj = parseJSONObject(raw);
          const phases = Array.isArray(obj?.phases) ? obj.phases : [];
          if (phases.length === 0) throw new Error('phases 为空');
          return json({
            phases,
            learningType,
            usedProfile: Boolean(profileStatic),
            usedMemory: Boolean(memorySnippet),
          });
        } catch (e) {
          console.error('[gen_path] 失败:', e);
          return json({ error: '生成路径失败,请稍后重试。' }, 500);
        }
      }

      case 'summarize_profile': {
        // 档案归纳(写入弧语义层)。消费某 space 自上次归纳以来的未处理事件:
        //   ① 代码重算计数/进度/节奏 ② LLM 归纳概念/薄弱点/深度
        //   ③ 合并写 dynamic、把本批事件置 processed=true(按事件去重,幂等)。
        const spaceId: string = body?.spaceId ?? '';
        if (!spaceId) return json({ error: '缺少 spaceId' }, 400);
        try {
          // 读现有档案(dynamic + learning_type)。
          const profRows = await sbRest(
            `space_profiles?select=dynamic,learning_type&space_id=eq.${spaceId}&limit=1`,
          );
          if (!profRows[0]) return json({ ok: false, error: '档案不存在' }, 404);
          const currentDynamic: Record<string, any> =
            profRows[0].dynamic && typeof profRows[0].dynamic === 'object'
              ? profRows[0].dynamic
              : {};
          const learningType = normalizeType(profRows[0].learning_type);

          // 拉未处理事件(幂等的核心:processed=false)。
          const events = await sbRest(
            `learning_events?select=id,type,payload,created_at&space_id=eq.${spaceId}&processed=is.false&order=created_at.asc&limit=200`,
          );

          // 计数永远重算(即使无事件,也保证 progress 等是最新)。
          const counts = await computeEngineeringCounts(spaceId);

          let merged: Record<string, any> = { ...currentDynamic };

          // 仅在有新事件时才跑 AI 归纳(省 token;无事件只刷计数)。
          if (events.length > 0) {
            const digest = buildEventDigest(events);
            const messages = buildSummarizeProfileMessages({
              learningType,
              dynamicExcerpt: currentDynamic,
              eventDigest: digest,
            });
            let patch: any = {};
            try {
              const raw = await callLLM({ tier: 'light', json: true, messages });
              patch = parseJSONObject(raw);
            } catch (llmErr) {
              // 归纳失败不阻断:计数照常写,事件不置 processed,下次再归纳。
              console.error('[summarize_profile] 归纳 LLM 失败:', llmErr);
              patch = null;
            }
            if (patch && typeof patch === 'object') {
              merged = mergeSemanticPatch(merged, patch);
            }
          }

          // 工程计数覆盖(确保计数永远由代码说了算,§2.2)。
          merged.pace = { ...(merged.pace ?? {}), ...counts.pace };
          merged.interaction_signals = {
            total_annotations: 0,
            ...(merged.interaction_signals ?? {}),
            ...counts.interaction,
          };
          merged.progress_snapshot = {
            ...(merged.progress_snapshot ?? {}),
            ...counts.progress_snapshot,
          };

          // 唯一一次写 dynamic。
          const wrote = await sbPatch(
            `space_profiles?space_id=eq.${spaceId}`,
            { dynamic: merged, updated_at: new Date().toISOString() },
          );

          // 标记本批事件已处理(幂等:重复触发不再消费)。仅在写库成功后置位。
          if (wrote && events.length > 0) {
            const ids = events.map((e: any) => e.id).join(',');
            await sbPatch(`learning_events?id=in.(${ids})`, { processed: true });
          }

          // 返回 dynamic 供 §4 验证「打印动态层」。
          return json({
            ok: wrote,
            processedCount: events.length,
            learningType,
            dynamic: merged,
          });
        } catch (e) {
          console.error('[summarize_profile] 失败:', e);
          return json({ error: '归纳失败,请稍后重试。' }, 500);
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
