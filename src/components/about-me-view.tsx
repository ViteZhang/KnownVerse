// 「关于我」页（迭代 §5.4）：展示 AI 对你的了解（用户级记忆），可逐条编辑 / 删除。
// 沿用既有设计系统（纸感、墨色、卡片）。数据在 app_users.memory。
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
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

import {
  entriesToMemory,
  fetchUserMemory,
  GROUP_LABEL,
  GROUP_ORDER,
  MemoryEntry,
  memoryToEntries,
  saveUserMemory,
  UserMemory,
} from '@/lib/user-memory';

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

export function AboutMeView({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [base, setBase] = useState<UserMemory>({});
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void Promise.resolve().then(async () => {
      setLoading(true);
      setDirty(false);
      const r = await fetchUserMemory();
      if (!active) return;
      setBase(r.memory);
      setEntries(memoryToEntries(r.memory));
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [visible]);

  const grouped = useMemo(() => {
    return GROUP_ORDER.map((g) => ({
      group: g,
      label: GROUP_LABEL[g],
      items: entries.filter((e) => e.group === g),
    })).filter((s) => s.items.length > 0);
  }, [entries]);

  const editEntry = (id: string, value: string) => {
    setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, value } : e)));
    setDirty(true);
  };
  const deleteEntry = (id: string) => {
    setEntries((prev) => prev.filter((e) => e.id !== id));
    setDirty(true);
  };

  const doSave = async () => {
    if (saving) return;
    setSaving(true);
    const memory = entriesToMemory(entries, base);
    const r = await saveUserMemory(memory);
    setSaving(false);
    if (r.ok) {
      setBase(memory);
      setDirty(false);
      onClose();
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={[styles.root, { paddingTop: insets.top }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.topbar}>
          <Text style={styles.title}>关于我</Text>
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
              { paddingBottom: insets.bottom + 100 },
            ]}>
            <Text style={styles.lead}>
              这些是 AI 对你的了解，会让它生成的内容更贴合你。可以随时修改或删除。
            </Text>

            {grouped.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>
                  还没有记录。建第一个学习空间、做完入学访谈后，AI
                  会在这里记下关于你的稳定信息。
                </Text>
              </View>
            ) : (
              grouped.map((section) => (
                <View key={section.group} style={styles.section}>
                  <Text style={styles.sectionLabel}>{section.label}</Text>
                  {section.items.map((e) => (
                    <View key={e.id} style={styles.entryCard}>
                      <TextInput
                        style={styles.entryInput}
                        value={e.value}
                        multiline
                        onChangeText={(t) => editEntry(e.id, t)}
                        placeholder="（留空并保存即删除此条）"
                        placeholderTextColor={C.inkFaint}
                      />
                      <Pressable
                        onPress={() => deleteEntry(e.id)}
                        hitSlop={8}
                        style={styles.entryDelete}>
                        <Text style={styles.entryDeleteText}>删除</Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              ))
            )}
          </ScrollView>
        )}

        {!loading && (
          <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
            <Pressable
              style={[styles.saveBtn, (!dirty || saving) && styles.saveBtnDisabled]}
              disabled={!dirty || saving}
              onPress={doSave}>
              <Text style={styles.saveBtnText}>
                {saving ? '保存中…' : dirty ? '保存修改' : '已是最新'}
              </Text>
            </Pressable>
          </View>
        )}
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
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  body: { padding: 18, gap: 18 },
  lead: { fontSize: 14, lineHeight: 21, color: C.inkSoft },
  emptyCard: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    padding: 16,
  },
  emptyText: { fontSize: 14, lineHeight: 22, color: C.inkSoft },
  section: { gap: 8 },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: C.accent,
    letterSpacing: 0.5,
  },
  entryCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  entryInput: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
    color: C.ink,
    padding: 0,
  },
  entryDelete: { paddingTop: 2 },
  entryDeleteText: { fontSize: 13, color: C.danger, fontWeight: '600' },
  footer: {
    paddingHorizontal: 18,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: C.line,
    backgroundColor: C.bg,
  },
  saveBtn: {
    backgroundColor: C.ink,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  saveBtnDisabled: { opacity: 0.4 },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
