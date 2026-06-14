// 落库:建空间 + 写档案 + 写路径（Step 3 §2.4 / §3）。
import { supabase } from '@/lib/supabase';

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
  if (ins.error) return { spaceId: null, error: ins.error.message };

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

/** 读最近创建的空间 + 其 phases/units（单空间阶段够用；多空间选择属 Step 4）。 */
export async function fetchLatestSpacePath(): Promise<SpacePath> {
  const sp = await supabase
    .from('spaces')
    .select('id,name,learning_type,created_at')
    .order('created_at', { ascending: false })
    .limit(1);
  if (sp.error) return { space: null, phases: [], error: sp.error.message };
  if (!sp.data || sp.data.length === 0)
    return { space: null, phases: [], error: null };

  const space = sp.data[0];
  const ph = await supabase
    .from('phases')
    .select('id,idx,title,status')
    .eq('space_id', space.id)
    .order('idx');
  if (ph.error) return { space, phases: [], error: ph.error.message };

  const un = await supabase
    .from('units')
    .select('id,idx,title,status,phase_id')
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
      .map((u: any) => ({ id: u.id, idx: u.idx, title: u.title, status: u.status })),
  }));

  return { space, phases, error: null };
}
