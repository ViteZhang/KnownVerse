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
  importFilesToSpace,
  ImportResult,
  PickedFile,
  pickImportFiles,
} from '@/lib/import';
import { fetchReadingProgress } from '@/lib/reading-progress';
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
  onOpenUnit: (unitId: string, anchor?: string | null) => void;
}) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [path, setPath] = useState<SpacePath | null>(null);
  // 断点续学：上次读到的单元 + 单元内位置（读服务端 reading_progress）。
  const [resume, setResume] = useState<{
    unitId: string;
    anchor: string | null;
    title: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // 空间设置菜单 + 导入流程。
  const [menuOpen, setMenuOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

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
    // 断点续学：读该空间的最近阅读位置，解析出单元标题用于「继续学习」按钮。
    const sid = res.space?.id;
    if (sid) {
      const prog = await fetchReadingProgress(sid);
      const unit = prog
        ? res.phases.flatMap((p) => p.units).find((u) => u.id === prog.unit_id)
        : null;
      setResume(
        prog && unit
          ? { unitId: prog.unit_id, anchor: prog.anchor, title: unit.title }
          : null,
      );
    } else {
      setResume(null);
    }
    setLoading(false);
  }, [spaceId]);

  // ── 导入内容(§2)────────────────────────────────────────────────────
  const openImport = () => {
    setMenuOpen(false);
    setPicked([]);
    setImportErr(null);
    setImportResult(null);
    setImportOpen(true);
  };

  const doPick = async () => {
    setImportErr(null);
    setImportResult(null);
    const r = await pickImportFiles();
    if (r.canceled) return;
    if (r.error) {
      setImportErr(r.error);
      return;
    }
    setPicked(r.files ?? []);
  };

  const doImport = async () => {
    if (!path?.space || picked.length === 0 || importing) return;
    setImporting(true);
    setImportErr(null);
    const res = await importFilesToSpace(path.space.id, picked);
    setImporting(false);
    if (!res.ok && res.error) {
      setImportErr(res.error);
      return;
    }
    setImportResult(res);
    setPicked([]);
    void load(); // 刷新路径,新「导入内容」阶段即时可见可进
  };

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
              <Pressable onPress={() => setMenuOpen(true)} hitSlop={10}>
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
            {resume && (
              <Pressable
                style={({ pressed }) => [
                  styles.resumeCard,
                  pressed && styles.resumeCardPressed,
                ]}
                onPress={() => onOpenUnit(resume.unitId, resume.anchor)}>
                <Text style={styles.resumeLabel}>继续学习</Text>
                <Text style={styles.resumeTitle} numberOfLines={2}>
                  {resume.title}
                </Text>
                <Text style={styles.resumeGo}>回到上次进度 →</Text>
              </Pressable>
            )}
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

        {/* 空间设置菜单(§2:导入内容 / 删除空间) */}
        <Modal visible={menuOpen} transparent animationType="fade">
          <Pressable style={styles.menuBackdrop} onPress={() => setMenuOpen(false)}>
            <View style={[styles.menuSheet, { paddingBottom: insets.bottom + 8 }]}>
              <Pressable
                style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}
                onPress={openImport}>
                <Text style={styles.menuItemText}>导入内容</Text>
                <Text style={styles.menuItemSub}>把已有的 md / txt / docx 逐字导入</Text>
              </Pressable>
              <View style={styles.menuDivider} />
              <Pressable
                style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}
                onPress={() => {
                  setMenuOpen(false);
                  setConfirmDelete(true);
                }}>
                <Text style={[styles.menuItemText, styles.menuItemDanger]}>删除空间</Text>
              </Pressable>
            </View>
          </Pressable>
        </Modal>

        {/* 导入内容流程(§2 选文件 → 上传 → 落库) */}
        <Modal visible={importOpen} transparent animationType="slide">
          <View style={styles.confirmBackdrop}>
            <View style={styles.importCard}>
              <Text style={styles.confirmTitle}>导入内容</Text>

              {importResult ? (
                // 成功态:汇报落库结果 + 跳过项。
                <View style={{ gap: 8 }}>
                  <Text style={styles.importDone}>
                    ✓ 已导入 {importResult.createdUnits ?? 0} 个单元
                    {importResult.createdPhases
                      ? `(新增「导入内容」阶段)`
                      : ''}
                    。
                  </Text>
                  {importResult.skipped && importResult.skipped.length > 0 && (
                    <View style={styles.skippedBox}>
                      <Text style={styles.skippedTitle}>以下文件被跳过:</Text>
                      {importResult.skipped.map((s, i) => (
                        <Text key={i} style={styles.skippedItem}>
                          ・{s.filename} —— {s.reason}
                        </Text>
                      ))}
                    </View>
                  )}
                  <Pressable
                    style={styles.primaryBtn}
                    onPress={() => setImportOpen(false)}>
                    <Text style={styles.primaryBtnText}>完成</Text>
                  </Pressable>
                </View>
              ) : (
                <View style={{ gap: 12 }}>
                  <Text style={styles.confirmText}>
                    选择已有的 md / txt / docx 文件,内容会逐字导入为可阅读、可「选词问 AI」的单元——不重新生成、不改写。
                  </Text>

                  <Pressable
                    style={({ pressed }) => [
                      styles.pickBtn,
                      pressed && styles.unitRowPressed,
                    ]}
                    disabled={importing}
                    onPress={doPick}>
                    <Text style={styles.pickBtnText}>
                      {picked.length > 0 ? '重新选择文件' : '选择文件'}
                    </Text>
                  </Pressable>

                  {picked.length > 0 && (
                    <View style={styles.pickedBox}>
                      {picked.map((f) => (
                        <Text key={f.tempId} style={styles.pickedItem} numberOfLines={1}>
                          ・{f.filename}
                        </Text>
                      ))}
                    </View>
                  )}

                  {importErr && <Text style={styles.importErr}>{importErr}</Text>}

                  <Pressable
                    style={[
                      styles.primaryBtn,
                      (picked.length === 0 || importing) && styles.btnDisabled,
                    ]}
                    disabled={picked.length === 0 || importing}
                    onPress={doImport}>
                    {importing ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.primaryBtnText}>
                        {picked.length > 0 ? `导入 ${picked.length} 个文件` : '导入'}
                      </Text>
                    )}
                  </Pressable>
                  <Pressable
                    style={styles.cancelBtn}
                    disabled={importing}
                    onPress={() => setImportOpen(false)}>
                    <Text style={styles.cancelBtnText}>取消</Text>
                  </Pressable>
                </View>
              )}
            </View>
          </View>
        </Modal>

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
  // 设置菜单(底部弹出)
  menuBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'flex-end',
  },
  menuSheet: {
    backgroundColor: C.card,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 8,
    paddingTop: 8,
  },
  menuItem: { paddingVertical: 14, paddingHorizontal: 16, borderRadius: 12, gap: 3 },
  menuItemPressed: { backgroundColor: C.accentSoft },
  menuItemText: { fontSize: 16, fontWeight: '600', color: C.ink },
  menuItemSub: { fontSize: 12.5, color: C.inkFaint },
  menuItemDanger: { color: '#B23B3B' },
  menuDivider: { height: 1, backgroundColor: C.line, marginHorizontal: 16 },
  // 导入流程
  importCard: {
    backgroundColor: C.bg,
    borderRadius: 18,
    padding: 22,
    gap: 12,
    maxWidth: 420,
    width: '100%',
  },
  pickBtn: {
    borderWidth: 1.5,
    borderColor: C.accent,
    borderStyle: 'dashed',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  pickBtnText: { color: C.accent, fontSize: 15, fontWeight: '600' },
  pickedBox: {
    backgroundColor: C.accentSoft,
    borderRadius: 10,
    padding: 12,
    gap: 4,
  },
  pickedItem: { fontSize: 13.5, color: C.inkSoft },
  importErr: { fontSize: 13, color: '#B23B3B', lineHeight: 19 },
  importDone: { fontSize: 15, color: '#2E7D32', fontWeight: '600', lineHeight: 22 },
  skippedBox: {
    backgroundColor: '#FBF3E8',
    borderRadius: 10,
    padding: 12,
    gap: 3,
  },
  skippedTitle: { fontSize: 13, fontWeight: '600', color: C.accent },
  skippedItem: { fontSize: 12.5, color: C.inkSoft, lineHeight: 18 },
  primaryBtn: {
    backgroundColor: C.accent,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 2,
    minHeight: 46,
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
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
  // 「继续学习」卡片（对齐网页端黑底 resume-hero）
  resumeCard: {
    backgroundColor: C.ink,
    borderRadius: 16,
    padding: 16,
    gap: 8,
  },
  resumeCardPressed: { opacity: 0.9 },
  resumeLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.8,
    color: 'rgba(255,255,255,0.6)',
    textTransform: 'uppercase',
  },
  resumeTitle: { fontSize: 16, fontWeight: '600', color: '#fff', lineHeight: 22 },
  resumeGo: { fontSize: 13, fontWeight: '600', color: C.accent, marginTop: 2 },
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
