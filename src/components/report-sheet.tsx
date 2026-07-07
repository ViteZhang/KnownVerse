// 举报 AI 回答的轻量弹层(Stage 2 §2.2):选原因 → 可选填补充 → 写库 → 轻确认。
// 失败不阻塞阅读体验。可在「单元实时回答 / 提问记录」等任意 AI 回答处复用。
import { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  REPORT_REASONS,
  type ReportReasonKey,
  submitReport,
} from '@/lib/reports';

const C = {
  paper: '#FAF8F3',
  card: '#FFFFFF',
  ink: '#1C1F26',
  inkSoft: '#565B66',
  inkFaint: '#9A9EA8',
  line: '#E7E4DD',
  accent: '#B0701A',
  accentSoft: '#FBF6EC',
  danger: '#B23B3B',
  ok: '#2E7D55',
} as const;

export function ReportSheet({
  visible,
  questionId,
  onClose,
}: {
  visible: boolean;
  // 被举报回答的 questions.id;实时回答未落库时传 null(仍可举报)。
  questionId: string | null;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [reason, setReason] = useState<ReportReasonKey | null>(null);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每次打开重置(React 推荐的「随 prop 变化在渲染期调整 state」写法,
  // 避免在 effect 里同步 setState 触发级联渲染)。
  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setReason(null);
      setDetail('');
      setBusy(false);
      setDone(false);
      setError(null);
    }
  }

  const submit = async () => {
    if (busy || !reason) return;
    setBusy(true);
    setError(null);
    const res = await submitReport({ questionId, reason, detail });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDone(true);
    // 轻确认后自动收起。
    setTimeout(onClose, 1200);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable style={styles.backdrop} onPress={busy ? undefined : onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 18 }]}>
          <View style={styles.handle} />
          {done ? (
            <View style={styles.doneBox}>
              <Text style={styles.doneTick}>✓</Text>
              <Text style={styles.doneText}>已收到,感谢反馈</Text>
            </View>
          ) : (
            <>
              <Text style={styles.title}>举报这条回答</Text>
              <Text style={styles.hint}>选择原因,帮助我们改进 AI 输出。</Text>

              <View style={styles.reasons}>
                {REPORT_REASONS.map((r) => {
                  const active = reason === r.key;
                  return (
                    <Pressable
                      key={r.key}
                      onPress={() => setReason(r.key)}
                      style={[styles.reason, active && styles.reasonActive]}>
                      <Text
                        style={[styles.reasonText, active && styles.reasonTextActive]}>
                        {r.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <TextInput
                style={styles.input}
                value={detail}
                onChangeText={setDetail}
                placeholder="补充说明（可选）"
                placeholderTextColor={C.inkFaint}
                multiline
                textAlignVertical="top"
                editable={!busy}
              />

              {error && <Text style={styles.error}>{error}</Text>}

              <Pressable
                style={[styles.submitBtn, (!reason || busy) && styles.submitDisabled]}
                disabled={!reason || busy}
                onPress={submit}>
                {busy ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.submitText}>提交举报</Text>
                )}
              </Pressable>
              <Pressable style={styles.cancelBtn} disabled={busy} onPress={onClose}>
                <Text style={styles.cancelText}>取消</Text>
              </Pressable>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  sheet: {
    backgroundColor: C.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
    paddingTop: 10,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
    gap: 12,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: C.line,
    alignSelf: 'center',
    marginBottom: 6,
  },
  title: { fontSize: 18, fontWeight: '700', color: C.ink },
  hint: { fontSize: 13, lineHeight: 19, color: C.inkSoft },
  reasons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  reason: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  reasonActive: { borderColor: C.accent, backgroundColor: C.accentSoft },
  reasonText: { fontSize: 13.5, color: C.inkSoft },
  reasonTextActive: { color: C.accent, fontWeight: '700' },
  input: {
    minHeight: 64,
    maxHeight: 120,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    backgroundColor: C.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 21,
    color: C.ink,
  },
  error: { fontSize: 13, color: C.danger, lineHeight: 19 },
  submitBtn: {
    backgroundColor: C.ink,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  submitDisabled: { opacity: 0.4 },
  submitText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  cancelBtn: { paddingVertical: 10, alignItems: 'center' },
  cancelText: { fontSize: 14, color: C.inkSoft, fontWeight: '600' },
  doneBox: { alignItems: 'center', paddingVertical: 28, gap: 10 },
  doneTick: { fontSize: 38, color: C.ok },
  doneText: { fontSize: 16, fontWeight: '600', color: C.ink },
});
