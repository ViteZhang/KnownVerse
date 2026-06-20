// 我的页（基础壳,§6.5）：昵称 + 身份 + 设置占位 + 退出登录。
// 注:邀请相关属 Step 5,本步不放。
import { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import * as Clipboard from 'expo-clipboard';

import { AboutAppView } from '@/components/about-app-view';
import { AboutMeView } from '@/components/about-me-view';
import { GeneralSettingsView } from '@/components/general-settings-view';
import { HelpFeedbackView } from '@/components/help-feedback-view';
import { signOut } from '@/lib/auth';
import { fetchMyInvites, InviteCode } from '@/lib/invites';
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
  danger: '#B23B3B',
} as const;

const SETTINGS = ['通用设置', '关于知识宇宙', '帮助与反馈'];

export function ProfileView({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState<string>('');
  const [codes, setCodes] = useState<InviteCode[]>([]);
  const [remaining, setRemaining] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [generalSettingsOpen, setGeneralSettingsOpen] = useState(false);
  const [aboutAppOpen, setAboutAppOpen] = useState(false);
  const [helpFeedbackOpen, setHelpFeedbackOpen] = useState(false);

  useEffect(() => {
    if (!visible) return;
    supabase.auth.getSession().then(({ data: { session } }) => {
      setEmail(session?.user?.email ?? '');
    });
    fetchMyInvites().then((r) => {
      setCodes(r.codes);
      setRemaining(r.remaining);
    });
  }, [visible]);

  const copyCode = async (code: string) => {
    await Clipboard.setStringAsync(code);
    setCopied(code);
    setTimeout(() => setCopied((c) => (c === code ? null : c)), 1500);
  };

  // 退出登录 → 会话清空,根布局自动回到登录页。
  const doSignOut = async () => {
    onClose();
    await signOut();
  };

  const nickname = email ? email.split('@')[0] : '学习者';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topbar}>
          <Text style={styles.title}>我的</Text>
          <Pressable onPress={onClose} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.profile}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>
                {nickname.slice(0, 1).toUpperCase()}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.nickname}>{nickname}</Text>
              <Text style={styles.identity}>内测用户</Text>
            </View>
          </View>

          {/* 关于我（迭代 §5.4）：AI 对你的了解，可查看 / 编辑 / 删除 */}
          <View style={styles.settings}>
            <Pressable
              style={styles.settingRow}
              onPress={() => setAboutOpen(true)}>
              <View style={{ flex: 1 }}>
                <Text style={styles.settingLabel}>关于我</Text>
                <Text style={styles.settingSub}>AI 对你的了解，让生成更贴合你</Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
            {SETTINGS.map((label) => {
              const open = () => {
                if (label === '通用设置') setGeneralSettingsOpen(true);
                else if (label === '关于知识宇宙') setAboutAppOpen(true);
                else if (label === '帮助与反馈') setHelpFeedbackOpen(true);
              };
              return (
                <Pressable
                  key={label}
                  style={[styles.settingRow, styles.settingDivider]}
                  onPress={open}>
                  <Text style={styles.settingLabel}>{label}</Text>
                  <Text style={styles.chevron}>›</Text>
                </Pressable>
              );
            })}
          </View>

          {/* 邀请好友（§7.4） */}
          <View style={styles.inviteCard}>
            <View style={styles.inviteHeadRow}>
              <Text style={styles.inviteTitle}>邀请好友</Text>
              <Text style={styles.inviteRemaining}>剩余 {remaining} 个名额</Text>
            </View>
            {codes.length === 0 ? (
              <Text style={styles.inviteEmpty}>你暂时没有邀请名额。</Text>
            ) : (
              <>
                <Text style={styles.inviteHint}>每个码限 1 人使用。</Text>
                {codes.map((c) => {
                  const used = !!c.used_by || !c.active;
                  return (
                    <View key={c.code} style={styles.codeRow}>
                      <Text style={[styles.codeText, used && styles.codeTextUsed]}>
                        {c.code}
                      </Text>
                      {used ? (
                        <Text style={styles.codeUsed}>已被激活</Text>
                      ) : (
                        <Pressable
                          style={styles.copyBtn}
                          onPress={() => copyCode(c.code)}>
                          <Text style={styles.copyText}>
                            {copied === c.code ? '已复制' : '复制'}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })}
              </>
            )}
          </View>

          <Pressable style={styles.signOutBtn} onPress={doSignOut}>
            <Text style={styles.signOutText}>退出登录</Text>
          </Pressable>
        </ScrollView>

        <AboutMeView visible={aboutOpen} onClose={() => setAboutOpen(false)} />
        <GeneralSettingsView
          visible={generalSettingsOpen}
          onClose={() => setGeneralSettingsOpen(false)}
        />
        <AboutAppView visible={aboutAppOpen} onClose={() => setAboutAppOpen(false)} />
        <HelpFeedbackView
          visible={helpFeedbackOpen}
          onClose={() => setHelpFeedbackOpen(false)}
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
  body: { padding: 18, gap: 18 },
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 16,
  },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: C.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 22, fontWeight: '700', color: C.accent },
  nickname: { fontSize: 18, fontWeight: '700', color: C.ink },
  identity: { fontSize: 13, color: C.inkSoft, marginTop: 2 },
  settings: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    paddingHorizontal: 16,
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 15,
  },
  settingDivider: { borderTopWidth: 1, borderTopColor: C.line },
  settingLabel: { fontSize: 15, color: C.ink },
  settingSub: { fontSize: 12, color: C.inkFaint, marginTop: 3 },
  chevron: { fontSize: 18, color: C.inkFaint },
  inviteCard: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  inviteHeadRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  inviteTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  inviteRemaining: { fontSize: 13, color: C.accent, fontWeight: '600' },
  inviteHint: { fontSize: 12, color: C.inkFaint },
  inviteEmpty: { fontSize: 14, color: C.inkSoft },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: C.accentSoft,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  codeText: {
    fontSize: 15,
    fontWeight: '700',
    color: C.ink,
    letterSpacing: 1,
  },
  codeTextUsed: { color: C.inkFaint, textDecorationLine: 'line-through' },
  codeUsed: { fontSize: 12, color: C.inkFaint },
  copyBtn: {
    backgroundColor: C.accent,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  copyText: { fontSize: 13, color: '#fff', fontWeight: '700' },
  signOutBtn: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  signOutText: { fontSize: 15, fontWeight: '700', color: C.danger },
  signedOutNote: {
    fontSize: 13,
    lineHeight: 20,
    color: C.inkFaint,
    textAlign: 'center',
    paddingVertical: 12,
  },
});
