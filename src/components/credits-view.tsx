// 积分中心(《终版》§8④⑤):余额 + 兑换激活码 + 积分流水。App 端合并为一屏 Modal。
// 兑换失败统一「无效或已被使用」(与后端一致,不区分原因,防探测码是否存在)。
import { useCallback, useEffect, useState } from 'react';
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

import {
  fetchLedger,
  getCreditStatus,
  redeemCode,
  REASON_LABEL,
  type CreditStatus,
  type LedgerRow,
} from '@/lib/credits';

const C = {
  bg: '#FBFAF8',
  card: '#FFFFFF',
  surface2: '#F6F2EA',
  ink: '#1C1F26',
  inkSoft: '#565B66',
  inkFaint: '#9A9EA8',
  line: '#E7E4DD',
  accent: '#B0701A',
  sage: '#5E7A6B',
  danger: '#C0584B',
} as const;

export function CreditsView({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const [credits, setCredits] = useState<CreditStatus | null>(null);
  const [rows, setRows] = useState<LedgerRow[] | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = useCallback(async () => {
    const [s, l] = await Promise.all([getCreditStatus(), fetchLedger()]);
    setCredits(s);
    setRows(l);
  }, []);

  useEffect(() => {
    if (visible) reload();
  }, [visible, reload]);

  const onRedeem = async () => {
    const v = code.trim().toUpperCase();
    if (!v || busy) return;
    setBusy(true);
    setMsg(null);
    const r = await redeemCode(v);
    setBusy(false);
    if (r.ok) {
      setMsg({ ok: true, text: `+${r.credits} 积分已到账 · 进入充值额度,永不过期。` });
      setCode('');
      reload();
    } else if (r.reason === 'too_many_attempts') {
      setMsg({ ok: false, text: '尝试次数过多,请 10 分钟后再试。' });
    } else {
      setMsg({ ok: false, text: '激活码无效或已被使用。' });
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.topbar}>
          <Text style={styles.topTitle}>积分</Text>
          <Pressable onPress={onClose} hitSlop={10}>
            <Text style={styles.close}>关闭</Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 30 }]}>
          {/* 余额 */}
          <View style={styles.balCard}>
            <Text style={styles.balN}>{credits?.balance ?? '…'}</Text>
            <Text style={styles.balU}>总积分</Text>
            {credits && (
              <Text style={styles.balSplit}>
                免费 {credits.free}/{credits.freeCap} · 充值 {credits.paid}
              </Text>
            )}
          </View>

          {/* 兑换激活码 */}
          <Text style={styles.secLabel}>兑换激活码</Text>
          <Text style={styles.secSub}>充值得来的积分永不过期,也不受免费额度上限影响。</Text>
          <View style={styles.codein}>
            <TextInput
              style={styles.codeInput}
              value={code}
              onChangeText={setCode}
              placeholder="KV-XXXX-XXXX-XXXX"
              placeholderTextColor={C.inkFaint}
              autoCapitalize="characters"
              maxLength={19}
            />
            <Pressable
              style={[styles.codeBtn, (!code.trim() || busy) && styles.btnDisabled]}
              disabled={!code.trim() || busy}
              onPress={onRedeem}>
              <Text style={styles.codeBtnText}>{busy ? '…' : '兑换'}</Text>
            </Pressable>
          </View>
          {msg && (
            <Text style={[styles.msg, msg.ok ? styles.msgOk : styles.msgErr]}>{msg.text}</Text>
          )}
          <Text style={styles.hint}>
            还没有码?加创始人微信,说要哪个档位(¥9.9 / ¥29.9 / ¥68),转账后收到激活码。
          </Text>

          {/* 积分流水 */}
          <Text style={[styles.secLabel, { marginTop: 26 }]}>积分流水</Text>
          {rows === null ? (
            <ActivityIndicator color={C.accent} style={{ marginTop: 16 }} />
          ) : rows.length === 0 ? (
            <Text style={styles.hint}>还没有任何积分记录。</Text>
          ) : (
            rows.map((r) => {
              const plus = r.delta > 0;
              return (
                <View key={r.id} style={styles.lgRow}>
                  <Text style={[styles.lgIcon, plus ? styles.lgPlus : styles.lgMinus]}>
                    {plus ? '↑' : '↓'}
                  </Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.lgTitle}>{REASON_LABEL[r.reason] ?? r.reason}</Text>
                    <Text style={styles.lgDate}>
                      {new Date(r.created_at).toLocaleString('zh-CN')}
                    </Text>
                  </View>
                  <Text style={[styles.lgV, plus ? styles.lgVPlus : styles.lgVMinus]}>
                    {plus ? '+' : ''}
                    {r.delta}
                  </Text>
                </View>
              );
            })
          )}
          <Text style={[styles.hint, { marginTop: 16 }]}>
            消耗时先扣免费额度、后扣充值额度 —— 你花钱买的积分永远最后被动用。
          </Text>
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
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  topTitle: { fontSize: 17, fontWeight: '700', color: C.ink },
  close: { fontSize: 14, color: C.inkSoft },
  body: { padding: 18, gap: 4 },

  balCard: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    marginBottom: 12,
  },
  balN: { fontSize: 34, fontWeight: '800', color: C.ink },
  balU: { fontSize: 13, color: C.inkFaint, marginTop: 2 },
  balSplit: { fontSize: 12.5, color: C.inkSoft, marginTop: 8 },

  secLabel: { fontSize: 14, fontWeight: '700', color: C.ink, marginTop: 8 },
  secSub: { fontSize: 12.5, color: C.inkSoft, marginTop: 4, lineHeight: 19 },
  codein: { flexDirection: 'row', gap: 9, marginTop: 12 },
  codeInput: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: C.line,
    borderRadius: 13,
    backgroundColor: C.card,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    letterSpacing: 1.5,
    color: C.ink,
  },
  codeBtn: {
    backgroundColor: C.ink,
    borderRadius: 13,
    paddingHorizontal: 22,
    justifyContent: 'center',
  },
  codeBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  btnDisabled: { opacity: 0.4 },
  msg: { marginTop: 12, fontSize: 13, padding: 11, borderRadius: 10, lineHeight: 19, overflow: 'hidden' },
  msgOk: { backgroundColor: 'rgba(94,122,107,0.14)', color: '#3E5A4B' },
  msgErr: { backgroundColor: 'rgba(192,88,75,0.10)', color: '#8E3F35' },
  hint: { fontSize: 12, color: C.inkFaint, marginTop: 12, lineHeight: 19 },

  lgRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F3EEE5',
  },
  lgIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    textAlign: 'center',
    lineHeight: 30,
    fontSize: 14,
    overflow: 'hidden',
  },
  lgPlus: { backgroundColor: 'rgba(94,122,107,0.14)', color: C.sage },
  lgMinus: { backgroundColor: C.surface2, color: C.inkSoft },
  lgTitle: { fontSize: 13.5, fontWeight: '600', color: C.ink },
  lgDate: { fontSize: 11, color: C.inkFaint, marginTop: 2 },
  lgV: { fontSize: 14, fontWeight: '700' },
  lgVPlus: { color: C.sage },
  lgVMinus: { color: C.inkSoft },
});
