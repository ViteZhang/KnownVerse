// 单元数据层（对应开工书 §3.2：units.content 存「块数组」而非富文本）
//
// content 形如：
//   [{ "type": "h2",   "text": "..." },
//    { "type": "para", "text": "..." },
//    { "type": "card", "text": "..." }]
// 这样 App 能逐块渲染、逐块可点 → 支撑后续「点段问 AI」。
import { supabase } from '@/lib/supabase';

/**
 * 种子单元的 id（Step 0 用）。
 * 填上你在 Supabase 里那条种子单元的 id，页面就「按 id 读这条单元」；
 * 留空则退回「读第一条单元」，方便没记 id 时也能跑。
 */
export const SEED_UNIT_ID = '';

/** 单元内容里的一个「块」。已知类型给出强类型，未知类型也能兜底渲染。 */
export type ContentBlock =
  // 单元导语（对应原型 rd-guide：琥珀色左边线、引导阅读）
  | { type: 'guide'; text: string }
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
