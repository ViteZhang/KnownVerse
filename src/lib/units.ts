// 单元数据层（对应开工书 §3.2：units.content 存「块数组」而非富文本）
//
// content 形如：
//   [{ "type": "h2",   "text": "..." },
//    { "type": "para", "text": "..." },
//    { "type": "card", "text": "..." }]
// 这样 App 能逐块渲染、逐块可点 → 支撑后续「点段问 AI」。
import { supabase } from '@/lib/supabase';

/**
 * 种子单元的 id（Step 0/2 开发期用）。
 * 填上你在 Supabase 里那条种子单元的 id，页面就「按 id 读这条单元」；
 * 留空则退回「读第一条单元」，方便没记 id 时也能跑。
 *
 * TODO(Step 4): 去掉这个写死 id。单元页应从导航参数拿 unitId
 *   （路径页/继续学习点进来时传入），不再绑定某一条具体记录。
 */
export const SEED_UNIT_ID = '04be5234-306d-42a0-855b-3d23dfc5d63d';

/** 单元内容里的一个「块」。已知类型给出强类型，未知类型也能兜底渲染。 */
export type ContentBlock =
  // 单元导语（对应原型 rd-guide：琥珀色左边线、引导阅读）
  | { type: 'guide'; text: string }
  // 学习目标（对应原型 rd-goals：方框勾选项卡片；items 数组）
  | { type: 'goals'; items: string[] }
  | { type: 'h2'; text: string }
  | { type: 'h3'; text: string }
  | { type: 'para'; text: string }
  | { type: 'card'; text: string }
  | { type: string; text?: string; [key: string]: unknown };

export type Unit = {
  id: string;
  space_id: string;
  phase_id: string | null;
  idx: number | null;
  title: string | null;
  status: 'not_generated' | 'learning' | 'done' | string | null;
  content: ContentBlock[] | null;
  generated_at: string | null;
};

export type FetchSeedUnitResult =
  | { unit: Unit; error: null }
  | { unit: null; error: string };

/**
 * 读取「种子单元」：Step 0 阶段只有一条手动塞入的单元，
 * 这里取第一条即可（按 idx 排序，拿最靠前的）。
 */
export async function fetchSeedUnit(): Promise<FetchSeedUnitResult> {
  const { data, error } = await supabase
    .from('units')
    .select('id, space_id, phase_id, idx, title, status, content, generated_at')
    .order('idx', { ascending: true })
    .limit(1);

  if (error) {
    return { unit: null, error: error.message };
  }
  if (!data || data.length === 0) {
    // 没报错但 0 行，最常见原因是 RLS：当前没有登录会话，
    // 种子单元被行级安全策略挡住了（见单元页里的提示）。
    return { unit: null, error: 'NO_ROWS' };
  }

  return { unit: data[0] as Unit, error: null };
}

/** 按 id 读取一条单元。 */
export async function fetchUnitById(id: string): Promise<FetchSeedUnitResult> {
  const { data, error } = await supabase
    .from('units')
    .select('id, space_id, phase_id, idx, title, status, content, generated_at')
    .eq('id', id)
    .maybeSingle();

  if (error) {
    return { unit: null, error: error.message };
  }
  if (!data) {
    // 没报错但查不到：要么 id 不对，要么被 RLS 挡住（当前未登录）。
    return { unit: null, error: 'NO_ROWS' };
  }

  return { unit: data as Unit, error: null };
}

/**
 * Step 0 入口：配了 SEED_UNIT_ID 就按 id 读，否则退回读第一条。
 */
export async function fetchUnitForReader(): Promise<FetchSeedUnitResult> {
  return SEED_UNIT_ID ? fetchUnitById(SEED_UNIT_ID) : fetchSeedUnit();
}

// ── 固化生成内容（Step 2 §6.4 / §2 第 4-5 步）──────────────────────────
/**
 * 把生成出的块数组写回 units 并标记 learning。
 * 失败静默重试一次;仍失败返回 ok:false（调用方应保留内存内容让用户继续读）。
 */
export async function persistUnitContent(
  unitId: string,
  content: ContentBlock[],
): Promise<{ ok: boolean; error: string | null }> {
  const row = {
    content,
    status: 'learning',
    generated_at: new Date().toISOString(),
  };
  const attempt = () => supabase.from('units').update(row).eq('id', unitId);

  let { error } = await attempt();
  if (error) {
    ({ error } = await attempt()); // 静默重试一次
  }
  if (error) {
    console.warn('[units] 固化失败（已重试一次）:', error.message);
    return { ok: false, error: error.message };
  }
  return { ok: true, error: null };
}

/**
 * 记一条 learning_events 底账（type='unit_generated'）。
 * 可选、尽力而为：失败只记日志，不影响主流程（施工 §4）。
 */
export async function logUnitGenerated(
  spaceId: string,
  unitId: string,
): Promise<void> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.user) return;
    const { error } = await supabase.from('learning_events').insert({
      user_id: session.user.id,
      space_id: spaceId,
      type: 'unit_generated',
      payload: { unitId },
    });
    if (error) console.warn('[learning_events] 写入失败:', error.message);
  } catch (e) {
    console.warn('[learning_events] 异常:', e);
  }
}
