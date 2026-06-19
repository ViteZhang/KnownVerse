// 空间结业页（§6.6）：结业印章 + 统计 + 回顾提问记录 + 开启新目标。
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RecordsView } from '@/components/records-view';
import { ensureTestSession } from '@/lib/auth';
import { fetchGraduationStats, GraduationStats } from '@/lib/spaces';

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

export function GraduationView({
  visible,
  spaceId,
  onClose,
  onNewSpace,
  onReview,
}: {
  visible: boolean;
  spaceId: string | null;
  onClose: () => void;
  onNewSpace: () => void;
  onReview: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<GraduationStats | null>(null);
  const [recordsOpen, setRecordsOpen] = useState(false);

  const load = useCallback(async () => {
    if (!spaceId) return;
    setLoading(true);
    await ensureTestSession();
    const res = await fetchGraduationStats(spaceId);
    setStats(res.stats);
    setLoading(false);
  }, [spaceId]);

  useEffect(() => {
    if (visible) void Promise.resolve().then(load);
  }, [visible, load]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topbar}>
          <Text style={styles.title}>空间结业</Text>
          <Pressable onPress={onClose} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={C.accent} />
          </View>
        ) : (
          <View style={[styles.body, { paddingBottom: insets.bottom + 24 }]}>
            <View style={styles.seal}>
              <Text style={styles.sealIcon}>🎓</Text>
              <Text style={styles.sealText}>结业</Text>
            </View>

            <Text style={styles.congrats}>恭喜你学完</Text>
            <Text style={styles.spaceName}>{stats?.spaceName ?? ''}</Text>

            <View style={styles.statsRow}>
              <Stat n={stats?.unitCount ?? 0} label="单元学完" />
              <Stat n={stats?.questionCount ?? 0} label="次提问" />
              <Stat n={stats?.weeks ?? 0} label="周坚持" />
            </View>

            <View style={styles.btns}>
              <Pressable
                style={styles.secondaryBtn}
                onPress={() => {
                  onClose();
                  setTimeout(onReview, 250);
                }}>
                <Text style={styles.secondaryText}>回到空间复习</Text>
              </Pressable>
              <Pressable
                style={styles.secondaryBtn}
                onPress={() => setRecordsOpen(true)}>
                <Text style={styles.secondaryText}>回顾提问记录</Text>
              </Pressable>
              <Pressable
                style={styles.primaryBtn}
                onPress={() => {
                  onClose();
                  setTimeout(onNewSpace, 250);
                }}>
                <Text style={styles.primaryText}>开启新目标</Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>

      <RecordsView
        visible={recordsOpen}
        spaceId={spaceId}
        onClose={() => setRecordsOpen(false)}
      />
    </Modal>
  );
}

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statNum}>{n}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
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
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  seal: {
    width: 120,
    height: 120,
    borderRadius: 60,
    borderWidth: 3,
    borderColor: C.accent,
    backgroundColor: C.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  sealIcon: { fontSize: 40 },
  sealText: { fontSize: 16, fontWeight: '800', color: C.accent, letterSpacing: 4 },
  congrats: { fontSize: 15, color: C.inkSoft },
  spaceName: {
    fontSize: 22,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
    marginBottom: 10,
  },
  statsRow: {
    flexDirection: 'row',
    gap: 14,
    marginVertical: 10,
  },
  stat: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 20,
    alignItems: 'center',
    minWidth: 90,
  },
  statNum: { fontSize: 26, fontWeight: '800', color: C.accent },
  statLabel: { fontSize: 12, color: C.inkSoft, marginTop: 4 },
  btns: { alignSelf: 'stretch', gap: 10, marginTop: 18, maxWidth: 420, width: '100%' },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  secondaryText: { fontSize: 15, fontWeight: '600', color: C.ink },
  primaryBtn: {
    backgroundColor: C.ink,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryText: { fontSize: 16, fontWeight: '700', color: '#fff' },
});
