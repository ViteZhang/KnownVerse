// 我的页（基础壳,§6.5）：昵称 + 身份 + 设置 + 邀请好友(持久邀请码) + 退出登录。
// 邀请改造见开放验证版 Stage1 §7:持久可复用邀请码 + 双边奖励 + 解锁来源展示。
import { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Share,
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
import {
  fetchReferralInfo,
  INVITE_BONUS_CAP,
  type ReferralInfo,
} from '@/lib/referral';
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
  const [info, setInfo] = useState<ReferralInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [generalSettingsOpen, setGeneralSettingsOpen] = useState(false);
  const [aboutAppOpen, setAboutAppOpen] = useState(false);
  const [helpFeedbackOpen, setHelpFeedbackOpen] = useState(false);

  useEffect(() => {
    if (!visible) return;
    supabase.auth.getSession().then(({ data: { session } }) => {
      setEmail(session?.user?.email ?? '');
    });
    fetchReferralInfo().then((r) => {
      if (!r.error) setInfo(r);
    });
  }, [visible]);

  const shareText = (code: string) =>
    `我在用「知识宇宙」边学边问,送你一个学习空间。用我的邀请码 ${code} 注册,你和我各解锁 1 个学习空间。`;

  const copyCode = async (code: string) => {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const shareCode = async (code: string) => {
    try {
      await Share.share({ message: shareText(code) });
    } catch {
      // 用户取消分享 / 不支持:静默。
    }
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
              <Text style={styles.identity}>知识宇宙学习者</Text>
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

          {/* 邀请好友（§7）：持久可复用邀请码 + 解锁来源 */}
          <View style={styles.inviteCard}>
            <Text style={styles.inviteTitle}>邀请好友</Text>
            <Text style={styles.inviteHint}>
              把邀请码发给朋友,每邀请 1 位成功注册,你和 TA 各解锁 1
              个学习空间(邀请最多再解锁 {INVITE_BONUS_CAP} 个)。
            </Text>

            {info?.referralCode ? (
              <>
                <View style={styles.codeRow}>
                  <Text style={styles.codeText}>{info.referralCode}</Text>
                  <View style={styles.codeActions}>
                    <Pressable
                      style={styles.copyBtn}
                      onPress={() => copyCode(info.referralCode!)}>
                      <Text style={styles.copyText}>
                        {copied ? '已复制' : '复制'}
                      </Text>
                    </Pressable>
                    <Pressable
                      style={styles.shareBtn}
                      onPress={() => shareCode(info.referralCode!)}>
                      <Text style={styles.shareText}>分享</Text>
                    </Pressable>
                  </View>
                </View>

                <View style={styles.statRow}>
                  <Stat label="已成功邀请" value={`${info.invitedCount} 人`} />
                  <Stat label="已解锁空间" value={`${info.spaceQuota} 个`} />
                  <Stat
                    label="邀请还能解锁"
                    value={`${Math.max(0, INVITE_BONUS_CAP - info.inviteSpaceBonus)} 个`}
                  />
                </View>

                <Text style={styles.sourceLine}>
                  来源:基础 {info.baseQuota}
                  {info.referralBonus > 0 ? ` · 被邀请 +${info.referralBonus}` : ''}
                  {info.inviteSpaceBonus > 0
                    ? ` · 邀请他人 +${info.inviteSpaceBonus}`
                    : ''}
                </Text>
              </>
            ) : (
              <Text style={styles.inviteEmpty}>邀请码加载中…</Text>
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

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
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
  inviteTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  inviteHint: { fontSize: 12, lineHeight: 18, color: C.inkFaint },
  inviteEmpty: { fontSize: 14, color: C.inkSoft },
  codeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: C.accentSoft,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  codeText: {
    fontSize: 18,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: 2,
  },
  codeActions: { flexDirection: 'row', gap: 8 },
  copyBtn: {
    backgroundColor: C.accent,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  copyText: { fontSize: 13, color: '#fff', fontWeight: '700' },
  shareBtn: {
    borderWidth: 1,
    borderColor: C.accent,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  shareText: { fontSize: 13, color: C.accent, fontWeight: '700' },
  statRow: { flexDirection: 'row', gap: 10, marginTop: 2 },
  stat: {
    flex: 1,
    backgroundColor: C.accentSoft,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  statValue: { fontSize: 16, fontWeight: '800', color: C.ink },
  statLabel: { fontSize: 11, color: C.inkSoft, marginTop: 3 },
  sourceLine: { fontSize: 12, color: C.inkFaint, marginTop: 2 },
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
