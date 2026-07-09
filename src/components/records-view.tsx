// 提问记录页（独立可复用,按 spaceId 读;§6.6 结业页「回顾提问记录」复用）。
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
import Markdown from 'react-native-markdown-display';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ReportSheet } from '@/components/report-sheet';
import { ensureTestSession } from '@/lib/auth';
import { fetchQuestions, QuestionRecord } from '@/lib/questions';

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

const mdStyles = {
  body: { fontSize: 14.5, lineHeight: 24, color: C.ink },
  strong: { fontWeight: '700' as const },
  bullet_list: { marginBottom: 6 },
};

function fmt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function RecordsView({
  visible,
  spaceId,
  onClose,
}: {
  visible: boolean;
  spaceId: string | null;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<QuestionRecord[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // 举报弹层:被举报回答的 questions.id(null=未打开)。
  const [reportId, setReportId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!spaceId) return;
    setLoading(true);
    setExpandedId(null);
    await ensureTestSession();
    const res = await fetchQuestions(spaceId);
    setRows(res.rows);
    setLoading(false);
  }, [spaceId]);

  useEffect(() => {
    if (visible) void Promise.resolve().then(load);
  }, [visible, load]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topbar}>
          <Text style={styles.title}>提问记录</Text>
          <Pressable onPress={onClose} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={C.accent} />
          </View>
        ) : rows.length === 0 ? (
          <View style={styles.center}>
            <Text style={styles.empty}>
              还没有提问。读到不懂的地方,点段落问我。
            </Text>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={[
              styles.list,
              { paddingBottom: insets.bottom + 24 },
            ]}>
            {rows.map((r) => {
              const expanded = expandedId === r.id;
              return (
                <Pressable
                  key={r.id}
                  style={styles.row}
                  onPress={() => setExpandedId(expanded ? null : r.id)}>
                  <Text style={styles.q} numberOfLines={expanded ? undefined : 2}>
                    {r.question}
                  </Text>
                  <View style={styles.meta}>
                    <Text style={styles.unitTag}>↩ {r.unit_title ?? '单元'}</Text>
                    <Text style={styles.time}>{fmt(r.created_at)}</Text>
                  </View>
                  {expanded && (
                    <View style={styles.expand}>
                      <View style={styles.quote}>
                        <Text style={styles.quoteText} numberOfLines={3}>
                          {r.selected_text}
                        </Text>
                      </View>
                      <Markdown style={mdStyles}>{r.answer}</Markdown>
                      <Pressable
                        hitSlop={8}
                        style={styles.reportBtn}
                        onPress={() => setReportId(r.id)}>
                        <Text style={styles.reportText}>举报这条回答</Text>
                      </Pressable>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        <ReportSheet
          visible={reportId !== null}
          questionId={reportId}
          onClose={() => setReportId(null)}
        />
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
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  title: { fontSize: 18, fontWeight: '700', color: C.ink },
  close: { fontSize: 14, color: C.inkSoft },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40 },
  empty: { fontSize: 15, lineHeight: 23, color: C.inkSoft, textAlign: 'center' },
  list: { paddingHorizontal: 18, paddingTop: 8, maxWidth: 760, width: '100%', alignSelf: 'center' },
  row: { borderBottomWidth: 1, borderBottomColor: C.line, paddingVertical: 16 },
  q: { fontSize: 16, lineHeight: 24, color: C.ink, marginBottom: 9 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  unitTag: {
    fontSize: 11.5,
    color: C.accent,
    backgroundColor: C.accentSoft,
    borderRadius: 10,
    paddingVertical: 3,
    paddingHorizontal: 9,
    overflow: 'hidden',
  },
  time: { fontSize: 11.5, color: C.inkFaint },
  expand: { marginTop: 12 },
  quote: {
    backgroundColor: C.accentSoft,
    borderLeftWidth: 2.5,
    borderLeftColor: 'rgba(221,149,39,0.5)',
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  quoteText: { fontSize: 14, lineHeight: 22, color: C.inkSoft },
  reportBtn: { alignSelf: 'flex-start', marginTop: 8, paddingVertical: 4 },
  reportText: { fontSize: 12.5, color: C.inkFaint, fontWeight: '600' },
});
