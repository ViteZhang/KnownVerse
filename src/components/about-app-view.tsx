import Constants from 'expo-constants';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openLegalLink } from '@/lib/legal';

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

export function AboutAppView({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const version = Constants.expoConfig?.version ?? '1.0.0';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topbar}>
          <Text style={styles.title}>关于知识宇宙</Text>
          <Pressable onPress={onClose} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.body,
            { paddingBottom: insets.bottom + 24 },
          ]}>
          <View style={styles.heroCard}>
            <Text style={styles.wordmark}>知识宇宙</Text>
            <View style={styles.metaRow}>
              <Text style={styles.version}>版本 {version}</Text>
              <Text style={styles.badge}>内测版</Text>
            </View>
            <Text style={styles.tagline}>
              把和 AI 的对话式学习，变成结构化、可沉淀的个人学习空间。
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>产品理念</Text>
            <Text style={styles.paragraph}>
              知识宇宙不是又一个聊天框。每一个学习目标都是一个独立的「学习空间」——有你的学习档案、有结构化的学习路径、有你在阅读现场随手问 AI 沉淀下来的问答。AI 带着「它对你的了解」回答，而不是给所有人同一个泛泛的答案。
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>用户协议与隐私政策</Text>
            <Pressable
              style={styles.linkRow}
              onPress={() => openLegalLink('terms')}>
              <Text style={styles.linkLabel}>用户协议</Text>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
            <Pressable
              style={[styles.linkRow, styles.linkDivider]}
              onPress={() => openLegalLink('privacy')}>
              <Text style={styles.linkLabel}>隐私政策</Text>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          </View>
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
  body: { padding: 18, gap: 16 },
  heroCard: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 18,
    padding: 20,
    gap: 12,
  },
  wordmark: { fontSize: 28, fontWeight: '800', color: C.ink, letterSpacing: 1.5 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  version: { fontSize: 13, color: C.inkSoft },
  badge: {
    backgroundColor: C.accentSoft,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    fontSize: 12,
    color: C.accent,
    fontWeight: '700',
  },
  tagline: { fontSize: 16, lineHeight: 24, color: C.ink, fontWeight: '600' },
  card: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  paragraph: { fontSize: 14, lineHeight: 23, color: C.inkSoft },
  linkRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
  },
  linkDivider: { borderTopWidth: 1, borderTopColor: C.line },
  linkLabel: { fontSize: 15, color: C.ink },
  chevron: { fontSize: 18, color: C.inkFaint },
});
