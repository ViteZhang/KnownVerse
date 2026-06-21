// 落库:建空间 + 写档案 + 写路径（Step 3 §2.4 / §3）。
import { supabase } from '@/lib/supabase';
import { logLearningEvent } from '@/lib/events';
import { triggerProfileSummarize } from '@/lib/profile';

export type PathPhase = {
  idx: number;
  title: string;
  units: { idx: number; title: string }[];
};

export type CreateSpaceInput = {
  spaceName: string;
  learningType: string;
  staticProfile: Record<string, unknown>;
};

/** 建 spaces 一行 + space_profiles 一行(static)。返回新 spaceId。 */
export async function createSpace(
  input: CreateSpaceInput,
): Promise<{ spaceId: string | null; error: string | null }> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.user) return { spaceId: null, error: '未登录' };

  const ins = await supabase
    .from('spaces')
    .insert({
      user_id: session.user.id,
      name: input.spaceName,
      learning_type: input.learningType,
    })
    .select('id')
    .single();
  if (ins.error) {
    const msg = /SPACE_LIMIT_REACHED/.test(ins.error.message)
      ? '已达当前可创建的学习空间上限。邀请好友可再解锁。'
      : ins.error.message;
    return { spaceId: null, error: msg };
  }

  const spaceId = ins.data.id as string;

  const prof = await supabase.from('space_profiles').insert({
    space_id: spaceId,
    schema_version: 1,
    learning_type: input.learningType,
    static: input.staticProfile,
    dynamic: {},
  });
  if (prof.error) return { spaceId: null, error: prof.error.message };

  return { spaceId, error: null };
}

/**
 * 落库 gen_path 返回的路径:phases(首阶段 active 其余 locked)+ units(not_generated)。
 */
export async function persistPath(
  spaceId: string,
  phases: PathPhase[],
): Promise<{
  ok: boolean;
  error: string | null;
  phaseCount: number;
  unitCount: number;
}> {
  let unitCount = 0;

  for (const p of phases) {
    const phaseIns = await supabase
      .from('phases')
      .insert({
        space_id: spaceId,
        idx: p.idx,
        title: p.title,
        status: p.idx === 1 ? 'active' : 'locked',
      })
      .select('id')
      .single();
    if (phaseIns.error) {
      return { ok: false, error: phaseIns.error.message, phaseCount: 0, unitCount };
    }
    const phaseId = phaseIns.data.id as string;

    const unitRows = (p.units ?? []).map((u) => ({
      space_id: spaceId,
      phase_id: phaseId,
      idx: u.idx,
      title: u.title,
      status: 'not_generated',
      content: null,
    }));
    if (unitRows.length > 0) {
      const uIns = await supabase.from('units').insert(unitRows);
      if (uIns.error) {
        return { ok: false, error: uIns.error.message, phaseCount: 0, unitCount };
      }
      unitCount += unitRows.length;
    }
  }

  return { ok: true, error: null, phaseCount: phases.length, unitCount };
}

// ── 读取空间路径（§6.5 路径页）──────────────────────────────────────
export type PathUnit = {
  id: string;
  idx: number;
  title: string;
  status: string;
  source: string; // 'generated' | 'imported'(§6:用于解锁判定与「导入」徽标)
};
export type PhaseWithUnits = {
  id: string;
  idx: number;
  title: string;
  status: string;
  units: PathUnit[];
};
export type SpacePath = {
  space: { id: string; name: string; learning_type: string } | null;
  phases: PhaseWithUnits[];
  error: string | null;
};

/** 读某空间(或最近创建的空间)+ 其 phases/units。 */
export async function fetchSpacePath(spaceId?: string): Promise<SpacePath> {
  let space: { id: string; name: string; learning_type: string } | null = null;
  if (spaceId) {
    const one = await supabase
      .from('spaces')
      .select('id,name,learning_type')
      .eq('id', spaceId)
      .maybeSingle();
    if (one.error) return { space: null, phases: [], error: one.error.message };
    space = one.data;
  } else {
    const sp = await supabase
      .from('spaces')
      .select('id,name,learning_type,created_at')
      .order('created_at', { ascending: false })
      .limit(1);
    if (sp.error) return { space: null, phases: [], error: sp.error.message };
    space = sp.data?.[0] ?? null;
  }
  if (!space) return { space: null, phases: [], error: null };
  const ph = await supabase
    .from('phases')
    .select('id,idx,title,status')
    .eq('space_id', space.id)
    .order('idx');
  if (ph.error) return { space, phases: [], error: ph.error.message };

  const un = await supabase
    .from('units')
    .select('id,idx,title,status,phase_id,source')
    .eq('space_id', space.id)
    .order('idx');
  if (un.error) return { space, phases: [], error: un.error.message };

  const phases: PhaseWithUnits[] = (ph.data ?? []).map((p: any) => ({
    id: p.id,
    idx: p.idx,
    title: p.title,
    status: p.status,
    units: (un.data ?? [])
      .filter((u: any) => u.phase_id === p.id)
      .map((u: any) => ({
        id: u.id,
        idx: u.idx,
        title: u.title,
        status: u.status,
        source: u.source ?? 'generated',
      })),
  }));

  return { space, phases, error: null };
}

// ── 阶段解锁(读时计算,§6.3 / §2）──────────────────────────────────────
export type ComputedPhase = PhaseWithUnits & {
  computed: 'done' | 'active' | 'locked';
};

/**
 * 按单元状态实时算阶段状态:
 * - 全部单元 done → 'done'
 * - 导入(目录+内容)阶段:单元全为 imported 且都已带内容(无 not_generated)→ 始终
 *   'active' 可读,且不参与顺序锁链(用户裁决:导入内容立即可读;只导内容/目录的区分见下)。
 * - 否则按顺序锁:之前(生成型)阶段都 done → 'active';还有没学完的 → 'locked'。
 *   注:只导「目录/学习计划」(imported 但 not_generated、无内容)走顺序锁,符合用户规则。
 */
export function computePhaseStatuses(phases: PhaseWithUnits[]): ComputedPhase[] {
  let priorAllDone = true;
  return phases.map((p) => {
    const hasUnits = p.units.length > 0;
    const allDone = hasUnits && p.units.every((u) => u.status === 'done');
    const importedReady =
      hasUnits &&
      p.units.every((u) => u.source === 'imported' && u.status !== 'not_generated');
    let computed: 'done' | 'active' | 'locked';
    if (allDone) {
      computed = 'done';
    } else if (importedReady) {
      computed = 'active'; // 不动 priorAllDone:导入阶段不锁后续生成阶段
    } else if (priorAllDone) {
      computed = 'active';
      priorAllDone = false;
    } else {
      computed = 'locked';
    }
    return { ...p, computed };
  });
}

/** 断点单元:按 (phase.idx, unit.idx) 顺序第一个未完成的单元(phases 须已按 idx 排序)。 */
export function findNextUnit(phases: PhaseWithUnits[]): PathUnit | null {
  for (const p of phases) {
    for (const u of p.units) {
      if (u.status !== 'done') return u;
    }
  }
  return null;
}

// ── 删除空间（迭代 §7）。RLS 允许 owner 删自己的;DB 级联删 profiles/phases/units/questions/events。
export async function deleteSpace(
  spaceId: string,
): Promise<{ ok: boolean; error: string | null }> {
  const del = await supabase.from('spaces').delete().eq('id', spaceId);
  if (del.error) return { ok: false, error: del.error.message };
  return { ok: true, error: null };
}

// ── 结业统计（§6.6）──────────────────────────────────────────────────
export type GraduationStats = {
  spaceName: string;
  unitCount: number;
  questionCount: number;
  weeks: number;
};

export async function fetchGraduationStats(
  spaceId: string,
): Promise<{ stats: GraduationStats | null; error: string | null }> {
  const sp = await supabase
    .from('spaces')
    .select('name,created_at')
    .eq('id', spaceId)
    .maybeSingle();
  if (sp.error) return { stats: null, error: sp.error.message };
  if (!sp.data) return { stats: null, error: '空间不存在' };

  const un = await supabase
    .from('units')
    .select('id', { count: 'exact', head: true })
    .eq('space_id', spaceId);
  const q = await supabase
    .from('questions')
    .select('id', { count: 'exact', head: true })
    .eq('space_id', spaceId);

  const created = new Date(sp.data.created_at).getTime();
  const weeks = Math.max(
    1,
    Math.ceil((Date.now() - created) / (7 * 24 * 3600 * 1000)),
  );

  return {
    stats: {
      spaceName: sp.data.name,
      unitCount: un.count ?? 0,
      questionCount: q.count ?? 0,
      weeks,
    },
    error: null,
  };
}

// ── 标记学完（§6.4）──────────────────────────────────────────────────
export async function markUnitDone(
  unitId: string,
  spaceId: string,
  meta?: { phaseId?: string | null; title?: string | null },
): Promise<{ ok: boolean; error: string | null }> {
  const up = await supabase
    .from('units')
    .update({ status: 'done' })
    .eq('id', unitId);
  if (up.error) return { ok: false, error: up.error.message };

  // 底账(尽力而为,§2.1)。payload 记 { unitId, phaseId, title }。
  await logLearningEvent('unit_completed', spaceId, {
    unitId,
    phaseId: meta?.phaseId ?? null,
    title: meta?.title ?? null,
  });

  // 单元完成 → 触发档案归纳(合并消费本单元期间的未处理事件,§2.3)。
  // fire-and-forget:不阻塞「标记学完」的交互。
  void triggerProfileSummarize(spaceId);

  return { ok: true, error: null };
}

// ── 首页空间卡片(进度 + 断点,读时计算,§2）────────────────────────────
export type SpaceCard = {
  id: string;
  name: string;
  learningType: string;
  total: number;
  done: number;
  nextUnitTitle: string | null; // 断点单元(第一个未完成)
  finished: boolean;
};

export async function fetchSpacesOverview(): Promise<{
  spaces: SpaceCard[];
  error: string | null;
}> {
  const sp = await supabase
    .from('spaces')
    .select('id,name,learning_type,created_at')
    .order('created_at', { ascending: false });
  if (sp.error) return { spaces: [], error: sp.error.message };
  const spaces = sp.data ?? [];
  if (spaces.length === 0) return { spaces: [], error: null };

  const ids = spaces.map((s: any) => s.id);
  const ph = await supabase
    .from('phases')
    .select('id,space_id,idx')
    .in('space_id', ids);
  const un = await supabase
    .from('units')
    .select('id,space_id,phase_id,idx,title,status')
    .in('space_id', ids);
  if (ph.error) return { spaces: [], error: ph.error.message };
  if (un.error) return { spaces: [], error: un.error.message };

  const phaseIdx = new Map<string, number>(
    (ph.data ?? []).map((p: any) => [p.id, p.idx]),
  );

  const cards: SpaceCard[] = spaces.map((s: any) => {
    const units = (un.data ?? []).filter((u: any) => u.space_id === s.id);
    // 按 (phase.idx, unit.idx) 排序
    const sorted = units.slice().sort((a: any, b: any) => {
      const pa = phaseIdx.get(a.phase_id) ?? 0;
      const pb = phaseIdx.get(b.phase_id) ?? 0;
      return pa !== pb ? pa - pb : a.idx - b.idx;
    });
    const total = sorted.length;
    const done = sorted.filter((u: any) => u.status === 'done').length;
    const next = sorted.find((u: any) => u.status !== 'done');
    return {
      id: s.id,
      name: s.name,
      learningType: s.learning_type,
      total,
      done,
      nextUnitTitle: next?.title ?? null,
      finished: total > 0 && done === total,
    };
  });

  return { spaces: cards, error: null };
}
