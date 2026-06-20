import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { submitFeedback } from '@/lib/feedback';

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
  success: '#2F7D4A',
} as const;

const FAQ = [
  {
    q: '怎么开始？',
    a: '首页点「＋ 新建学习空间」，告诉 AI 你想学什么，它会访谈你并生成学习路径。',
  },
  {
    q: '怎么问 AI？',
    a: '在单元正文里点中段落或长按句子问 AI，回答会结合你的学习档案。',
  },
  {
    q: '学过的还能复习吗？',
    a: '能。已完成的空间不会消失，任意学过的单元都能重新打开阅读。',
  },
  {
    q: '空间能删吗？',
    a: '能。进空间路径页右上「⋯」→ 删除空间。删除后不可恢复。',
  },
  {
    q: '名额上限？',
    a: '内测期每人最多 3 个学习空间。',
  },
] as const;

export function HelpFeedbackView({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [content, setContent] = useState('');
  const [contact, setContact] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const canSubmit = content.trim().length > 0 && !submitting;

  const doSubmit = async () => {
    if (submitting) return;
    if (!content.trim()) {
      setMessage({ type: 'error', text: '请先写下你的反馈' });
      return;
    }
    setSubmitting(true);
    setMessage(null);
    const res = await submitFeedback({ content, contact });
    setSubmitting(false);
    if (res.ok) {
      setContent('');
      setContact('');
      setMessage({ type: 'ok', text: '已收到，谢谢！' });
    } else {
      setMessage({ type: 'error', text: res.error ?? '提交失败，请稍后再试' });
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={[styles.root, { paddingTop: insets.top }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.topbar}>
          <Text style={styles.title}>帮助与反馈</Text>
          <Pressable onPress={onClose} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            styles.body,
            { paddingBottom: insets.bottom + 32 },
          ]}>
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>常见问题</Text>
            {FAQ.map((item, idx) => (
              <View key={item.q} style={[styles.faqItem, idx > 0 && styles.divider]}>
                <Text style={styles.question}>{item.q}</Text>
                <Text style={styles.answer}>{item.a}</Text>
              </View>
            ))}
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>反馈</Text>
            <Text style={styles.hint}>
              内测期最需要真实反馈：哪里卡住、哪里困惑、哪里不像一个好用的学习工具，都可以直接写给我们。
            </Text>
            <TextInput
              style={styles.feedbackInput}
              value={content}
              onChangeText={(t) => {
                setContent(t);
                if (message) setMessage(null);
              }}
              placeholder="写下你的反馈…"
              placeholderTextColor={C.inkFaint}
              multiline
              textAlignVertical="top"
            />
            <TextInput
              style={styles.contactInput}
              value={contact}
              onChangeText={setContact}
              placeholder="联系方式（可选）"
              placeholderTextColor={C.inkFaint}
              autoCapitalize="none"
            />
            {message && (
              <Text
                style={[
                  styles.message,
                  message.type === 'ok' ? styles.messageOk : styles.messageError,
                ]}>
                {message.text}
              </Text>
            )}
            <Pressable
              style={[styles.submitBtn, !canSubmit && styles.submitBtnDisabled]}
              disabled={!canSubmit}
              onPress={doSubmit}>
              <Text style={styles.submitText}>{submitting ? '提交中…' : '提交反馈'}</Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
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
  card: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: C.ink },
  faqItem: { gap: 5 },
  divider: { borderTopWidth: 1, borderTopColor: C.line, paddingTop: 12 },
  question: { fontSize: 15, fontWeight: '700', color: C.ink },
  answer: { fontSize: 14, lineHeight: 22, color: C.inkSoft },
  hint: { fontSize: 13, lineHeight: 20, color: C.inkFaint },
  feedbackInput: {
    minHeight: 120,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    backgroundColor: C.bg,
    padding: 12,
    fontSize: 15,
    lineHeight: 22,
    color: C.ink,
  },
  contactInput: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    backgroundColor: C.bg,
    paddingVertical: 11,
    paddingHorizontal: 12,
    fontSize: 15,
    color: C.ink,
  },
  message: { fontSize: 13, lineHeight: 20 },
  messageOk: { color: C.success },
  messageError: { color: C.danger },
  submitBtn: {
    backgroundColor: C.ink,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  submitBtnDisabled: { opacity: 0.4 },
  submitText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
