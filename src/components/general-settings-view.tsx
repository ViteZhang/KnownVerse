import { useEffect, useState } from 'react';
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

import { fetchMyInvites } from '@/lib/invites';
import { supabase } from '@/lib/supabase';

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

export function GeneralSettingsView({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [userId, setUserId] = useState('');
  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void Promise.resolve().then(async () => {
      setLoading(true);
      const [{ data: { session } }, inviteRes] = await Promise.all([
        supabase.auth.getSession(),
        fetchMyInvites(),
      ]);
      if (!active) return;
      setEmail(session?.user?.email ?? '');
      setUserId(session?.user?.id ?? '');
      setRemaining(inviteRes.remaining);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [visible]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topbar}>
          <Text style={styles.title}>通用设置</Text>
          <Pressable onPress={onClose} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={C.accent} />
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={[
              styles.body,
              { paddingBottom: insets.bottom + 24 },
            ]}>
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>账号</Text>
              <InfoRow label="登录身份" value={email || '未登录'} />
              <InfoRow label="用户 ID" value={userId || '—'} mono />
              <InfoRow label="身份" value="内测用户" />
              <InfoRow label="邀请名额" value={`剩余 ${remaining} 个`} />
            </View>

            <View style={styles.card}>
              <View style={styles.rowTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowLabel}>学习提醒</Text>
                  <Text style={styles.rowHint}>每日学习提醒与推送通知</Text>
                </View>
                <Text style={styles.badge}>即将上线</Text>
              </View>
            </View>

            <Text style={styles.footnote}>
              内测期设置会保持克制，只保留真实可用项；阅读字号、推送提醒等能力会在后续批次单独设计。
            </Text>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function InfoRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={[styles.infoValue, mono && styles.mono]} numberOfLines={1}>
        {value}
      </Text>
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
  body: { padding: 18, gap: 16 },
  card: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: C.line,
  },
  infoLabel: { fontSize: 14, color: C.inkSoft },
  infoValue: { flex: 1, textAlign: 'right', fontSize: 14, color: C.ink },
  mono: { fontSize: 11, color: C.inkFaint },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowLabel: { fontSize: 15, color: C.ink, fontWeight: '600' },
  rowHint: { fontSize: 12, color: C.inkFaint, marginTop: 3 },
  badge: {
    backgroundColor: C.accentSoft,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    fontSize: 12,
    color: C.accent,
    fontWeight: '700',
  },
  footnote: { fontSize: 13, lineHeight: 20, color: C.inkFaint },
});
