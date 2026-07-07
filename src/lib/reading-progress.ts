// 断点续学（跨端）：读写服务端表 reading_progress。
// 与网页端同一张表、同一套 anchor 约定（anchor=标题块在 content[] 里的序号，字符串）。
// 主键 (user_id, space_id)：每个空间只保留一条最新进度，upsert 冲突即更新，last-write-wins。
// best-effort：写失败不打断阅读；只用当前用户会话，RLS 兜底，绝不用 service-role。
import { supabase } from '@/lib/supabase';

export type ReadingProgress = {
  unit_id: string;
  anchor: string | null;
};

/** upsert 当前阅读位置。失败静默（断点是增强项，不阻塞阅读）。 */
export async function saveReadingProgress(
  spaceId: string,
  unitId: string,
  anchor: string | null,
): Promise<void> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.user) return;
    await supabase.from('reading_progress').upsert(
      {
        user_id: session.user.id,
        space_id: spaceId,
        unit_id: unitId,
        anchor,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,space_id' },
    );
  } catch {
    // 静默：断点写入不该影响阅读。
  }
}

/** 读某空间的断点位置（无表/无记录都返回 null，不报错）。 */
export async function fetchReadingProgress(
  spaceId: string,
): Promise<ReadingProgress | null> {
  try {
    const { data, error } = await supabase
      .from('reading_progress')
      .select('unit_id, anchor')
      .eq('space_id', spaceId)
      .maybeSingle();
    if (error || !data) return null;
    return { unit_id: data.unit_id, anchor: data.anchor ?? null };
  } catch {
    return null;
  }
}
