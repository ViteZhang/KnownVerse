// 纯积分制 App 端小部件(《终版》§8①):余额芯片 + 每日签到卡。
// 展示型组件:数据由父级(首页)持有并下传;签到点击回调父级刷新。
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { claimDaily, type CreditStatus } from '@/lib/credits';

const C = {
  card: '#FFFFFF',
  surface2: '#F6F2EA',
  ink: '#1C1F26',
  inkSoft: '#565B66',
  inkFaint: '#9A9EA8',
  line: '#E7E4DD',
  accent: '#B0701A',
  accentSoft: '#FBF6EC',
  accentLine: 'rgba(176,112,26,0.4)',
  danger: '#C0584B',
} as const;

// 余额芯片:总积分(free+paid),低于 10 变暖红。可点(进积分流水)。
export function CreditChip({
  credits,
  onPress,
}: {
  credits: CreditStatus | null;
  onPress?: () => void;
}) {
  if (!credits) return null;
  const low = credits.balance < 10;
  return (
    <Pressable style={styles.chip} onPress={onPress} hitSlop={6}>
      <View style={styles.coin}>
        <Text style={styles.coinText}>积</Text>
      </View>
      <Text style={[styles.chipN, low && styles.chipNlow]}>{credits.balance}</Text>
    </Pressable>
  );
}

// 每日签到卡三态(§8①):文案必须诚实区分,免费桶满时发 0 也照实说。
export function CheckinCard({
  credits,
  onClaimed,
}: {
  credits: CreditStatus | null;
  onClaimed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  if (!credits) return null;

  const capped = credits.free >= credits.freeCap;
  const checked = credits.checkedToday;

  const onClaim = async () => {
    if (busy || checked) return;
    setBusy(true);
    const r = await claimDaily();
    setBusy(false);
    if (r.ok) {
      setFlash(r.capped ? '已签到,但免费额度已满,本次发放 0' : `签到成功 +${r.granted}`);
      setTimeout(() => setFlash(null), 2200);
      onClaimed();
    }
  };

  let title: string;
  let desc: string;
  if (checked) {
    title = '今天已签到';
    desc = `明天再来 +${credits.checkinCredits}。免费积分不会过期,放心攒。`;
  } else if (capped) {
    title = '免费额度已满';
    desc = `免费额度最多存 ${credits.freeCap},先用掉一些再来签到。充值额度不受影响。`;
  } else {
    title = `今日签到 +${credits.checkinCredits} 积分`;
    desc = `每天来一次,积分自动到账。免费额度最多存 ${credits.freeCap}。`;
  }

  return (
    <View style={[styles.checkin, capped && !checked && styles.checkinCapped]}>
      <View style={styles.ciTx}>
        <Text style={styles.ciT}>{flash ?? title}</Text>
        <Text style={styles.ciD}>{desc}</Text>
      </View>
      <Pressable
        style={[styles.ciBtn, (checked || busy) && styles.ciBtnDisabled]}
        onPress={onClaim}
        disabled={checked || busy}>
        <Text style={[styles.ciBtnText, (checked || busy) && styles.ciBtnTextDisabled]}>
          {checked ? '今天已签' : busy ? '…' : '签到'}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: C.surface2,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  coin: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: C.accentSoft,
    borderWidth: 1,
    borderColor: C.accentLine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coinText: { fontSize: 10, fontWeight: '800', color: C.accent },
  chipN: { fontSize: 14, fontWeight: '700', color: C.ink },
  chipNlow: { color: C.danger },

  checkin: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 14,
    backgroundColor: C.accentSoft,
    padding: 14,
  },
  checkinCapped: { backgroundColor: C.surface2 },
  ciTx: { flex: 1 },
  ciT: { fontSize: 14, fontWeight: '700', color: C.ink },
  ciD: { fontSize: 12, lineHeight: 18, color: C.inkSoft, marginTop: 3 },
  ciBtn: {
    backgroundColor: C.ink,
    borderRadius: 11,
    paddingVertical: 10,
    paddingHorizontal: 18,
  },
  ciBtnDisabled: { backgroundColor: C.surface2, borderWidth: 1, borderColor: C.line },
  ciBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  ciBtnTextDisabled: { color: C.inkFaint },
});
