// 学习路径页（Step 3 §6.5）：读最近空间的 phases/units 分阶段渲染。
// 点单元 → onOpenUnit(unitId)（调用方把它指向单元页;content 为 null 走现生成）。
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ensureTestSession } from '@/lib/auth';
import {
  computePhaseStatuses,
  deleteSpace,
  fetchSpacePath,
  PathUnit,
  SpacePath,
} from '@/lib/spaces';

const C = {
  bg: '#FBFAF8',
  card: '#FFFFFF',
  ink: '#1C1F26',
  inkSoft: '#565B66',
  inkFaint: '#9A9EA8',
  line: '#E7E4DD',
  accent: '#B0701A',
  accentSoft: '#FBF6EC',
} as const;

function statusLabel(s: string): { text: string; color: string } {
  switch (s) {
    case 'done':
      return { text: '已完成', color: '#2E7D32' };
    case 'learning':
      return { text: '学习中', color: C.accent };
    default:
      return { text: '未学', color: C.inkFaint };
  }
}

export function PathView({
  visible,
  spaceId,
  onClose,
  onOpenUnit,
}: {
  visible: boolean;
  spaceId: string | null;
  onClose: () => void;
  onOpenUnit: (unitId: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [path, setPath] = useState<SpacePath | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const doDelete = async () => {
    if (!path?.space || deleting) return;
    setDeleting(true);
    const r = await deleteSpace(path.space.id);
    setDeleting(false);
    setConfirmDelete(false);
    if (r.ok) {
      // 先让二次确认 Modal 完整关闭，再关闭路径页。
      // iOS 上嵌套 Modal 同一帧连续关闭偶发黑屏。
      setPath(null);
      setTimeout(onClose, 120); // 关闭回首页(调用方会刷新列表,名额恢复)
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    await ensureTestSession();
    const res = await fetchSpacePath(spaceId ?? undefined);
    setPath(res);
    setLoading(false);
  }, [spaceId]);

  useEffect(() => {
    if (visible) void Promise.resolve().then(load);
  }, [visible, load]);

  const openUnit = (u: PathUnit) => {
    onOpenUnit(u.id);
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topbar}>
          <Text style={styles.topTitle} numberOfLines={1}>
            {path?.space?.name ?? '学习路径'}
          </Text>
          <View style={styles.topActions}>
            {path?.space && (
              <Pressable onPress={() => setConfirmDelete(true)} hitSlop={10}>
                <Text style={styles.more}>⋯</Text>
              </Pressable>
            )}
            <Pressable onPress={onClose} hitSlop={10}>
              <Text style={styles.close}>关闭</Text>
            </Pressable>
          </View>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={C.accent} />
            <Text style={styles.hint}>正在读取学习路径…</Text>
          </View>
        ) : !path?.space ? (
          <View style={styles.center}>
            <Text style={styles.emptyText}>
              还没有学习空间。回首页「＋ 新建学习空间」创建一个吧。
            </Text>
          </View>
        ) : path.error ? (
          <View style={styles.center}>
            <Text style={styles.emptyText}>读取出错:{path.error}</Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={[
              styles.list,
              { paddingBottom: insets.bottom + 24 },
            ]}>
            {computePhaseStatuses(path.phases).map((p) => {
              const locked = p.computed === 'locked';
              return (
                <View key={p.id} style={styles.phase}>
                  <View style={styles.phaseHead}>
                    <Text
                      style={[styles.phaseTitle, locked && styles.phaseTitleLocked]}>
                      {p.computed === 'done' ? '✓ ' : ''}
                      {p.title}
                    </Text>
                    {locked && <Text style={styles.phaseLock}>🔒</Text>}
                  </View>
                  {p.units.map((u) => {
                    if (locked) {
                      // 锁住的阶段:单元不可进入。
                      return (
                        <View key={u.id} style={[styles.unitRow, styles.unitRowLocked]}>
                          <Text style={[styles.unitIdx, styles.unitIdxLocked]}>
                            {u.idx}
                          </Text>
                          <Text
                            style={[styles.unitTitle, styles.unitTitleLocked]}
                            numberOfLines={2}>
                            {u.title}
                          </Text>
                          <Text style={styles.unitStatusLocked}>未解锁</Text>
                        </View>
                      );
                    }
                    const st = statusLabel(u.status);
                    return (
                      <Pressable
                        key={u.id}
                        style={({ pressed }) => [
                          styles.unitRow,
                          pressed && styles.unitRowPressed,
                        ]}
                        onPress={() => openUnit(u)}>
                        <Text style={styles.unitIdx}>{u.idx}</Text>
                        <Text style={styles.unitTitle} numberOfLines={2}>
                          {u.title}
                        </Text>
                        <Text style={[styles.unitStatus, { color: st.color }]}>
                          {st.text}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              );
            })}
          </ScrollView>
        )}

        {/* 删除空间二次确认（迭代 §7） */}
        <Modal visible={confirmDelete} transparent animationType="fade">
          <View style={styles.confirmBackdrop}>
            <View style={styles.confirmCard}>
              <Text style={styles.confirmTitle}>删除这个学习空间?</Text>
              <Text style={styles.confirmText}>
                此操作不可恢复——该空间的路径、单元、提问记录都会一并清除。
              </Text>
              <Pressable
                style={[styles.deleteBtn, deleting && styles.btnDisabled]}
                disabled={deleting}
                onPress={doDelete}>
                <Text style={styles.deleteBtnText}>
                  {deleting ? '删除中…' : '删除空间'}
                </Text>
              </Pressable>
              <Pressable
                style={styles.cancelBtn}
                onPress={() => setConfirmDelete(false)}>
                <Text style={styles.cancelBtnText}>取消</Text>
              </Pressable>
            </View>
          </View>
        </Modal>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  topbar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    gap: 12,
  },
  topTitle: { flex: 1, fontSize: 17, fontWeight: '700', color: C.ink },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  more: { fontSize: 22, color: C.inkSoft, lineHeight: 22 },
  close: { fontSize: 14, color: C.inkSoft },
  confirmBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 30,
  },
  confirmCard: {
    backgroundColor: C.bg,
    borderRadius: 18,
    padding: 22,
    gap: 10,
    maxWidth: 380,
    width: '100%',
  },
  confirmTitle: { fontSize: 18, fontWeight: '700', color: C.ink },
  confirmText: { fontSize: 14, lineHeight: 21, color: C.inkSoft },
  deleteBtn: {
    backgroundColor: '#B23B3B',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 6,
  },
  btnDisabled: { opacity: 0.5 },
  deleteBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  cancelBtn: { paddingVertical: 12, alignItems: 'center' },
  cancelBtnText: { color: C.inkSoft, fontSize: 15, fontWeight: '600' },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 30,
  },
  hint: { fontSize: 14, color: C.inkSoft },
  emptyText: {
    fontSize: 15,
    lineHeight: 23,
    color: C.inkSoft,
    textAlign: 'center',
  },
  list: { padding: 16, gap: 18, maxWidth: 760, width: '100%', alignSelf: 'center' },
  phase: { gap: 8 },
  phaseHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  phaseTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  phaseTitleLocked: { color: C.inkFaint },
  phaseLock: { fontSize: 13 },
  unitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 14,
  },
  unitRowPressed: { backgroundColor: C.accentSoft },
  unitRowLocked: { opacity: 0.5, backgroundColor: '#F4F1EC' },
  unitIdxLocked: { backgroundColor: '#ECE6DB', color: C.inkFaint },
  unitTitleLocked: { color: C.inkFaint },
  unitStatusLocked: { fontSize: 12, fontWeight: '600', color: C.inkFaint },
  unitIdx: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: C.accentSoft,
    color: C.accent,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 22,
  },
  unitTitle: { flex: 1, fontSize: 15, lineHeight: 21, color: C.ink },
  unitStatus: { fontSize: 12, fontWeight: '600' },
});
