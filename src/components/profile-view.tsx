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

const SETTINGS = ['通用设置', '关于学径', '帮助与反馈'];

export function ProfileView({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState<string>('');
  const [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setSignedOut(false);
    supabase.auth.getSession().then(({ data: { session } }) => {
      setEmail(session?.user?.email ?? '');
    });
  }, [visible]);

  const signOut = async () => {
    await supabase.auth.signOut();
    setSignedOut(true);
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

          <View style={styles.settings}>
            {SETTINGS.map((label, i) => (
              <View
                key={label}
                style={[styles.settingRow, i > 0 && styles.settingDivider]}>
                <Text style={styles.settingLabel}>{label}</Text>
                <Text style={styles.chevron}>›</Text>
              </View>
            ))}
          </View>

          {signedOut ? (
            <Text style={styles.signedOutNote}>
              已退出登录。正式登录页将在 Step 5 接入。
            </Text>
          ) : (
            <Pressable style={styles.signOutBtn} onPress={signOut}>
              <Text style={styles.signOutText}>退出登录</Text>
            </Pressable>
          )}
        </ScrollView>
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
  chevron: { fontSize: 18, color: C.inkFaint },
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
