// 登录页（开放验证版 Stage1 §5/§6）。未登录时由根布局显示。
// 开放注册:不再需要邀请码即可登录/注册;邮箱登录/注册为主(OAuth 待控制台配好再接);
// 可选「有邀请码?」入口把码暂存,成功登录后由首页应用一次(§6.2);
// registration_open 安全阀为 false 时关闭入口(§6.1)。
import { useEffect, useState } from 'react';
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

import { isRegistrationOpen } from '@/lib/app-config';
import {
  resendSignupOtp,
  signIn,
  signUpWithEmail,
  verifySignupOtp,
} from '@/lib/auth';
import { openLegalLink } from '@/lib/legal';
import { setPendingReferral } from '@/lib/referral';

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
  ok: '#2E7D55',
} as const;

type Mode = 'login' | 'register';

export function AuthScreen() {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [codeOpen, setCodeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 注册后进入「输入验证码」步骤(OTP);otp 为 6 位数字。
  const [step, setStep] = useState<'form' | 'otp'>('form');
  const [otp, setOtp] = useState('');

  // 安全阀:进页面先读 registration_open(§6.1)。null=加载中。
  const [regOpen, setRegOpen] = useState<boolean | null>(null);
  useEffect(() => {
    isRegistrationOpen().then(setRegOpen);
  }, []);

  const submit = async () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    if (!email.trim() || !password) {
      setError('请填写邮箱和密码。');
      return;
    }
    if (mode === 'register' && password.length < 6) {
      setError('密码至少 6 位。');
      return;
    }
    setBusy(true);
    // 有邀请码先暂存(成功登录后由首页应用一次,§6.2)。
    if (code.trim()) await setPendingReferral(code);

    if (mode === 'login') {
      const res = await signIn(email, password);
      setBusy(false);
      if (!res.ok) setError(res.error);
      // 成功:onAuthStateChange 更新会话,根布局切到 App;邀请码在首页应用。
    } else {
      const res = await signUpWithEmail(email, password);
      setBusy(false);
      if (!res.ok) {
        setError(res.error);
      } else if (res.needConfirm) {
        // 项目开了「邮箱确认」:进入验证码步骤(6 位 OTP);邀请码已暂存,确认登录后由首页应用。
        setOtp('');
        setStep('otp');
        setNotice(`验证码已发送到 ${email.trim().toLowerCase()}`);
      }
      // 未开确认:signUp 即带会话,根布局自动切到 App。
    }
  };

  // 校验 6 位验证码 → 成功即确认邮箱 + 登录,根布局自动切到 App。
  const verifyOtp = async () => {
    if (busy) return;
    setError(null);
    if (otp.trim().length < 6) {
      setError('请输入 6 位验证码。');
      return;
    }
    setBusy(true);
    const res = await verifySignupOtp(email, otp);
    setBusy(false);
    if (!res.ok) setError(res.error);
    // 成功:onAuthStateChange 更新会话,根布局切到 App。
  };

  const resendOtp = async () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    const res = await resendSignupOtp(email);
    setBusy(false);
    setNotice(res.ok ? '验证码已重新发送。' : null);
    if (!res.ok) setError(res.error);
  };

  const backToForm = () => {
    setStep('form');
    setOtp('');
    setError(null);
    setNotice(null);
  };

  // 安全阀加载中。
  if (regOpen === null) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator color={C.accent} />
      </View>
    );
  }

  // 安全阀关闭:隐藏入口(§6.1)。
  if (regOpen === false) {
    return (
      <View style={[styles.root, styles.center, { padding: 32 }]}>
        <Text style={styles.wordmark}>知识宇宙</Text>
        <Text style={[styles.tagline, { marginTop: 16 }]}>
          注册暂时已满,请稍后再来。
        </Text>
      </View>
    );
  }

  // 验证码步骤(注册后,§6 OTP 确认)。
  if (step === 'otp') {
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
          <Text style={styles.wordmark}>知识宇宙</Text>
          <Text style={styles.tagline}>验证你的邮箱,即可开始。</Text>

          <View style={styles.form}>
            <Text style={styles.otpHint}>
              我们给 {email.trim().toLowerCase()} 发了一个 6 位验证码,填进下面。
            </Text>
            <TextInput
              style={styles.otpInput}
              value={otp}
              onChangeText={(v) => setOtp(v.replace(/[^0-9]/g, '').slice(0, 6))}
              placeholder="6 位验证码"
              placeholderTextColor={C.inkFaint}
              keyboardType="number-pad"
              maxLength={6}
              autoFocus
            />

            {error && <Text style={styles.error}>{error}</Text>}
            {notice && <Text style={styles.notice}>{notice}</Text>}

            <Pressable
              style={[styles.primaryBtn, busy && styles.btnDisabled]}
              disabled={busy}
              onPress={verifyOtp}>
              {busy ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryText}>确认并进入</Text>
              )}
            </Pressable>

            <View style={styles.otpFootRow}>
              <Pressable onPress={resendOtp} disabled={busy}>
                <Text style={styles.codeToggle}>没收到?重新发送</Text>
              </Pressable>
              <Pressable onPress={backToForm} disabled={busy}>
                <Text style={styles.otpBack}>改邮箱</Text>
              </Pressable>
            </View>

            <ConsentLine />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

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
        <Text style={styles.wordmark}>知识宇宙</Text>
        <Text style={styles.tagline}>从一个目标开始,边学边问。</Text>

        {/* 登录 / 注册 切换 */}
        <View style={styles.tabs}>
          <Tab label="登录" active={mode === 'login'} onPress={() => setMode('login')} />
          <Tab
            label="注册"
            active={mode === 'register'}
            onPress={() => setMode('register')}
          />
        </View>

        <View style={styles.form}>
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

          {/* 可选「有邀请码?」入口(§6.2) */}
          {!codeOpen ? (
            <Pressable onPress={() => setCodeOpen(true)}>
              <Text style={styles.codeToggle}>有邀请码?点此填写</Text>
            </Pressable>
          ) : (
            <Field
              label="邀请码（可选）"
              value={code}
              onChange={setCode}
              placeholder="粘贴朋友给你的邀请码"
              autoCapitalize="characters"
            />
          )}

          {error && <Text style={styles.error}>{error}</Text>}
          {notice && <Text style={styles.notice}>{notice}</Text>}

          <Pressable
            style={[styles.primaryBtn, busy && styles.btnDisabled]}
            disabled={busy}
            onPress={submit}>
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.primaryText}>
                {mode === 'login' ? '登录' : '注册并进入'}
              </Text>
            )}
          </Pressable>
        </View>

        <Text style={styles.footHint}>
          {mode === 'login'
            ? '新朋友也可以直接「注册」一个账号。'
            : '注册即创建你的学习空间,默认可建 2 个。'}
        </Text>

        <ConsentLine />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// 注册同意行(Stage 2 §3):书名号部分可点开;OAuth 与邮箱注册都覆盖。
function ConsentLine() {
  return (
    <Text style={styles.consent}>
      注册即代表你同意
      <Text style={styles.consentLink} onPress={() => openLegalLink('terms')}>
        《用户协议》
      </Text>
      与
      <Text style={styles.consentLink} onPress={() => openLegalLink('privacy')}>
        《隐私政策》
      </Text>
    </Text>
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
    <Pressable style={[styles.tab, active && styles.tabActive]} onPress={onPress}>
      <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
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
  center: { alignItems: 'center', justifyContent: 'center' },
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
  codeToggle: {
    fontSize: 13,
    color: C.accent,
    fontWeight: '600',
    paddingVertical: 2,
  },
  error: { fontSize: 13, color: C.danger, lineHeight: 19 },
  notice: { fontSize: 13, color: C.ok, lineHeight: 19 },
  otpHint: { fontSize: 14, color: C.inkSoft, lineHeight: 21 },
  otpInput: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    backgroundColor: C.card,
    paddingHorizontal: 14,
    paddingVertical: 14,
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: 8,
    textAlign: 'center',
    color: C.ink,
  },
  otpFootRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  otpBack: { fontSize: 13, color: C.inkFaint, fontWeight: '600' },
  primaryBtn: {
    backgroundColor: C.ink,
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 4,
  },
  btnDisabled: { opacity: 0.6 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  footHint: {
    fontSize: 13,
    color: C.inkFaint,
    textAlign: 'center',
    marginTop: 10,
    lineHeight: 19,
  },
  consent: {
    fontSize: 12,
    color: C.inkFaint,
    textAlign: 'center',
    marginTop: 18,
    lineHeight: 18,
  },
  consentLink: { color: C.accent, fontWeight: '600' },
});
