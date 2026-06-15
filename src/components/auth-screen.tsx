// 登录 / 激活 / 申请内测页（Step 5 §7.3）。未登录时由根布局显示。
import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { redeemInvite, signIn } from '@/lib/auth';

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

// 内测申请联系方式（你的小号微信，按需替换）。
const WECHAT_ID = 'learnpath_beta';

type Mode = 'login' | 'activate';

export function AuthScreen() {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>('login');
  const [code, setCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);

  const submit = async () => {
    if (busy) return;
    setError(null);
    if (!email.trim() || !password) {
      setError('请填写邮箱和密码。');
      return;
    }
    if (mode === 'activate' && !code.trim()) {
      setError('请填写邀请码。');
      return;
    }
    setBusy(true);
    const res =
      mode === 'login'
        ? await signIn(email, password)
        : await redeemInvite(code, email, password);
    setBusy(false);
    if (!res.ok) setError(res.error);
    // 成功:onAuthStateChange 会更新会话,根布局自动切到 App。
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 },
        ]}
        keyboardShouldPersistTaps="handled">
        <Text style={styles.wordmark}>学径</Text>
        <Text style={styles.tagline}>从一个目标开始,边学边问。</Text>

        {/* 登录 / 激活 切换 */}
        <View style={styles.tabs}>
          <Tab label="登录" active={mode === 'login'} onPress={() => setMode('login')} />
          <Tab
            label="激活内测"
            active={mode === 'activate'}
            onPress={() => setMode('activate')}
          />
        </View>

        <View style={styles.form}>
          {mode === 'activate' && (
            <Field
              label="邀请码"
              value={code}
              onChange={setCode}
              placeholder="如 LX-SEED-A1"
              autoCapitalize="characters"
            />
          )}
          <Field
            label="邮箱"
            value={email}
            onChange={setEmail}
            placeholder="you@example.com"
            keyboardType="email-address"
            autoCapitalize="none"
          />
          <Field
            label="密码"
            value={password}
            onChange={setPassword}
            placeholder="至少 6 位"
            secureTextEntry
            autoCapitalize="none"
          />

          {error && <Text style={styles.error}>{error}</Text>}

          <Pressable
            style={[styles.primaryBtn, busy && styles.btnDisabled]}
            disabled={busy}
            onPress={submit}>
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.primaryText}>
                {mode === 'login' ? '登录' : '激活并进入'}
              </Text>
            )}
          </Pressable>
        </View>

        <Pressable onPress={() => setApplyOpen((v) => !v)}>
          <Text style={styles.applyLink}>没有邀请码?申请内测名额</Text>
        </Pressable>

        {applyOpen && (
          <View style={styles.applyCard}>
            <View style={styles.qrBox}>
              <Text style={styles.qrPlaceholder}>[ 小号二维码 ]</Text>
            </View>
            <Text style={styles.applyText}>
              加内测小号微信,说一句你想学什么,我会发你邀请码。
            </Text>
            <Text style={styles.wechat}>微信号:{WECHAT_ID}</Text>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Tab({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={[styles.tab, active && styles.tabActive]}
      onPress={onPress}>
      <Text style={[styles.tabText, active && styles.tabTextActive]}>
        {label}
      </Text>
    </Pressable>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  secureTextEntry,
  keyboardType,
  autoCapitalize,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  keyboardType?: 'email-address' | 'default';
  autoCapitalize?: 'none' | 'characters' | 'sentences';
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={C.inkFaint}
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  content: {
    paddingHorizontal: 24,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
    gap: 14,
  },
  wordmark: {
    fontSize: 34,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: 2,
    textAlign: 'center',
  },
  tagline: {
    fontSize: 14,
    color: C.inkSoft,
    textAlign: 'center',
    marginBottom: 12,
  },
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#F0EDE6',
    borderRadius: 12,
    padding: 4,
  },
  tab: { flex: 1, paddingVertical: 10, alignItems: 'center', borderRadius: 9 },
  tabActive: { backgroundColor: C.card },
  tabText: { fontSize: 15, color: C.inkSoft, fontWeight: '600' },
  tabTextActive: { color: C.ink, fontWeight: '700' },
  form: { gap: 12, marginTop: 6 },
  field: { gap: 6 },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: C.inkFaint },
  input: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    backgroundColor: C.card,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: C.ink,
  },
  error: { fontSize: 13, color: C.danger, lineHeight: 19 },
  primaryBtn: {
    backgroundColor: C.accent,
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 4,
  },
  btnDisabled: { opacity: 0.6 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  applyLink: {
    fontSize: 14,
    color: C.accent,
    textAlign: 'center',
    marginTop: 10,
    fontWeight: '600',
  },
  applyCard: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 18,
    alignItems: 'center',
    gap: 10,
    marginTop: 6,
  },
  qrBox: {
    width: 140,
    height: 140,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrPlaceholder: { fontSize: 13, color: C.inkFaint },
  applyText: {
    fontSize: 14,
    lineHeight: 21,
    color: C.inkSoft,
    textAlign: 'center',
  },
  wechat: { fontSize: 15, fontWeight: '700', color: C.ink },
});
