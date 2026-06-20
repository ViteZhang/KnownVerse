// 档案动态层的纯逻辑(无 IO、无 LLM、可单测)。
// 把这些确定性函数从 index.ts 抽出,既便于离线验证「合并/去重/互斥联动/转写」,
// 也让 index.ts 的归纳任务只负责编排(读 → 算 → 调 AI → 合并 → 写)。

// 把 dynamic 转写成「学习者动态画像」片段(规范 §6.2 稳定模板,纯代码、不调 AI)。
// 字段为空时整行省略,绝不输出 "null"。这是「越学越懂你」在生成端的兑现点。
export function buildDynamicSnippet(d: Record<string, any> | null): string {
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
export function buildWeakPointsSnippet(d: Record<string, any> | null): string {
  if (!d || typeof d !== 'object') return '';
  const weak = Array.isArray(d.weak_points)
    ? d.weak_points
        .filter((w: any) => w?.status === 'open' || w?.status === 'improving')
        .map((w: any) => w?.topic)
        .filter(Boolean)
    : [];
  return weak.length ? weak.join('、') : '';
}

// 把本批未处理事件压成给 AI 的「证据摘要」(只给语义线索)。
export function buildEventDigest(events: any[]): string {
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

export function normKey(s: unknown): string {
  return String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// 把 AI 的 Merge Patch 合并进现有 dynamic 的语义字段(add 去重 + update 按键定位)。
export function mergeSemanticPatch(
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
