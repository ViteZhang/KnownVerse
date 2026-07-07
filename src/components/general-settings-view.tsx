import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openLegalLink } from '@/lib/legal';
import { deleteAccount } from '@/lib/account';
import { fetchReferralInfo } from '@/lib/referral';
import { supabase } from '@/lib/supabase';

// 删除二次确认要求用户主动键入的词(防误触,Stage 2 §1)。
const CONFIRM_WORD = '删除';

const C = {
  bg: '#FBFAF8',
  card: '#FFFFFF',
  ink: '#1C1F26',
  inkSoft: '#565B66',
  inkFaint: '#9A9EA8',
  line: '#E7E4DD',
  accent: '#B0701A',
  accentSoft: '#FBF6EC',
  danger: '#B23B3B',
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
  const [quota, setQuota] = useState(0);
  // 删除账号二次确认。
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const openConfirm = () => {
    setConfirmText('');
    setDeleteError(null);
    setConfirmOpen(true);
  };

  const doDelete = async () => {
    if (deleting || confirmText.trim() !== CONFIRM_WORD) return;
    setDeleting(true);
    setDeleteError(null);
    const res = await deleteAccount();
    if (!res.ok) {
      setDeleting(false);
      setDeleteError(res.error);
      return;
    }
    // 成功:deleteAccount 已登出,根布局会自动切回登录页(本页随之卸载)。
  };

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void Promise.resolve().then(async () => {
      setLoading(true);
      const [{ data: { session } }, info] = await Promise.all([
        supabase.auth.getSession(),
        fetchReferralInfo(),
      ]);
      if (!active) return;
      setEmail(session?.user?.email ?? '');
      setUserId(session?.user?.id ?? '');
      if (!info.error) setQuota(info.spaceQuota);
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
              <InfoRow label="可创建学习空间" value={`${quota} 个`} />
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

            {/* 法务条款(Stage 2 §3):应用内可访问隐私政策 / 用户协议 */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>条款与隐私</Text>
              <LinkRow label="隐私政策" onPress={() => openLegalLink('privacy')} />
              <LinkRow
                label="用户协议"
                onPress={() => openLegalLink('terms')}
                divider
              />
            </View>

            {/* 危险操作(Stage 2 §1):账号删除(苹果硬要求) */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>账号管理</Text>
              <Pressable
                style={[styles.linkRow, styles.settingDivider]}
                onPress={openConfirm}>
                <Text style={styles.dangerLabel}>删除账号</Text>
                <Text style={styles.chevron}>›</Text>
              </Pressable>
              <Text style={styles.dangerHint}>
                永久移除你的账号与全部学习内容,不可恢复。
              </Text>
            </View>

            <Text style={styles.footnote}>
              内测期设置会保持克制，只保留真实可用项；阅读字号、推送提醒等能力会在后续批次单独设计。
            </Text>
          </ScrollView>
        )}

        {/* 删除账号二次确认(Stage 2 §1.2):说明范围 + 主动键入"删除"防误触 */}
        <Modal
          visible={confirmOpen}
          transparent
          animationType="fade"
          onRequestClose={() => !deleting && setConfirmOpen(false)}>
          <View style={styles.confirmBackdrop}>
            <View style={styles.confirmCard}>
              <Text style={styles.confirmTitle}>删除账号</Text>
              <Text style={styles.confirmBody}>
                删除账号将永久移除你的账号与全部学习内容(空间 / 档案 / 路径 /
                提问 / AI 问答 / 关于我记忆),不可恢复。
              </Text>
              <Text style={styles.confirmPrompt}>
                如果确认,请在下方输入「{CONFIRM_WORD}」。
              </Text>
              <TextInput
                style={styles.confirmInput}
                value={confirmText}
                onChangeText={setConfirmText}
                placeholder={CONFIRM_WORD}
                placeholderTextColor={C.inkFaint}
                editable={!deleting}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {deleteError && <Text style={styles.confirmError}>{deleteError}</Text>}
              <Pressable
                style={[
                  styles.confirmDeleteBtn,
                  (confirmText.trim() !== CONFIRM_WORD || deleting) &&
                    styles.confirmDeleteBtnDisabled,
                ]}
                disabled={confirmText.trim() !== CONFIRM_WORD || deleting}
                onPress={doDelete}>
                {deleting ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.confirmDeleteText}>永久删除账号</Text>
                )}
              </Pressable>
              <Pressable
                style={styles.confirmCancelBtn}
                disabled={deleting}
                onPress={() => setConfirmOpen(false)}>
                <Text style={styles.confirmCancelText}>取消</Text>
              </Pressable>
            </View>
          </View>
        </Modal>
      </View>
    </Modal>
  );
}

function LinkRow({
  label,
  onPress,
  divider,
}: {
  label: string;
  onPress: () => void;
  divider?: boolean;
}) {
  return (
    <Pressable
      style={[styles.linkRow, divider && styles.settingDivider]}
      onPress={onPress}>
      <Text style={styles.linkLabel}>{label}</Text>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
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
  linkRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 13,
  },
  linkLabel: { fontSize: 15, color: C.ink },
  chevron: { fontSize: 18, color: C.inkFaint },
  settingDivider: { borderTopWidth: 1, borderTopColor: C.line },
  dangerLabel: { fontSize: 15, color: C.danger, fontWeight: '600' },
  dangerHint: { fontSize: 12, lineHeight: 18, color: C.inkFaint, marginTop: 2 },
  confirmBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
  },
  confirmCard: {
    backgroundColor: C.card,
    borderRadius: 18,
    padding: 22,
    width: '100%',
    maxWidth: 420,
    gap: 12,
  },
  confirmTitle: { fontSize: 18, fontWeight: '700', color: C.danger },
  confirmBody: { fontSize: 14, lineHeight: 22, color: C.ink },
  confirmPrompt: { fontSize: 13, lineHeight: 20, color: C.inkSoft },
  confirmInput: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: C.ink,
  },
  confirmError: { fontSize: 13, color: C.danger, lineHeight: 19 },
  confirmDeleteBtn: {
    backgroundColor: C.danger,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 2,
  },
  confirmDeleteBtnDisabled: { opacity: 0.4 },
  confirmDeleteText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  confirmCancelBtn: { paddingVertical: 12, alignItems: 'center' },
  confirmCancelText: { fontSize: 15, color: C.inkSoft, fontWeight: '600' },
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
