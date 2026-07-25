import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CheckinCard, CreditChip } from '@/components/credit-bar';
import { CreditsView } from '@/components/credits-view';
import { NewSpaceFlow } from '@/components/new-space-flow';
import { PathView } from '@/components/path-view';
import { ProfileView } from '@/components/profile-view';
import { ensureTestSession } from '@/lib/auth';
import { getCreditStatus, type CreditStatus } from '@/lib/credits';
import { setCurrentUnitId } from '@/lib/current-unit';
import { applyPendingReferral } from '@/lib/referral';
import { fetchSpacesOverview, SpaceCard } from '@/lib/spaces';

const C = {
  bg: '#FBFAF8',
  card: '#FFFFFF',
  ink: '#1C1F26',
  inkSoft: '#565B66',
  inkFaint: '#9A9EA8',
  line: '#E7E4DD',
  accent: '#B0701A',
  accentSoft: '#FBF6EC',
  track: '#ECE6DB',
} as const;

const TYPE_LABEL: Record<string, string> = {
  knowledge_career: '知识职业型',
  skill_practice: '技能练习型',
  exam: '应试型',
  reading_reflection: '思辨阅读型',
};

export default function HomeScreen() {
  const insets = useSafeAreaInsets();

  const [loading, setLoading] = useState(true);
  const [spaces, setSpaces] = useState<SpaceCard[]>([]);
  const [flowOpen, setFlowOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [pathSpaceId, setPathSpaceId] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  // 积分余额(§8①):余额芯片 + 签到卡共用。
  const [credits, setCredits] = useState<CreditStatus | null>(null);
  // 邀请码应用成功的轻提示(§6.2),3s 自动消失。
  const [toast, setToast] = useState<string | null>(null);

  // 纯积分制:建空间由积分承担(访谈开始前扣 50),不再按空间额度前置拦。
  // 硬上限(space_hard_cap,防滥用)由服务端触发器兜底;客户端直接进流程,
  // 由扣费确认页处理积分不足。
  const tryNewSpace = () => setFlowOpen(true);

  const reloadCredits = useCallback(() => {
    getCreditStatus().then(setCredits);
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    await ensureTestSession();
    // 登录后应用暂存的邀请码一次(§6.2)。幂等;成功才轻提示,无效/已邀过静默。
    const applied = await applyPendingReferral();
    const [res] = await Promise.all([fetchSpacesOverview(), reloadCredits()]);
    setSpaces(res.spaces);
    setLoading(false);
    if (applied?.applied) {
      reloadCredits();
      setToast(`已为你和邀请人各 +${applied.credits ?? 50} 积分`);
      setTimeout(() => setToast(null), 3000);
    }
  }, [reloadCredits]);

  // 进入/回到首页都刷新(标记学完后进度能更新)。
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  const openSpace = (s: SpaceCard) => {
    // 首页点击任意空间都进入路径页。
    // 已完成空间后续从首页回来，应直接进入路径页复习已固化的单元内容。
    setPathSpaceId(s.id);
    setPathOpen(true);
  };

  const openUnitFromPath = (unitId: string, anchor: string | null = null) => {
    setCurrentUnitId(unitId, anchor);
    setPathOpen(false);
    setTimeout(() => router.push('/unit'), 200);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* 顶栏 */}
      <View style={styles.topbar}>
        <View>
          <Text style={styles.wordmark}>知识宇宙</Text>
          <Text style={styles.greeting}>继续你的学习</Text>
        </View>
        <View style={styles.topRight}>
          <CreditChip credits={credits} onPress={() => setCreditsOpen(true)} />
          <Pressable
            style={styles.avatar}
            hitSlop={8}
            onPress={() => setProfileOpen(true)}>
            <Text style={styles.avatarText}>我</Text>
          </Pressable>
        </View>
      </View>

      {credits && (
        <View style={styles.checkinWrap}>
          <CheckinCard credits={credits} onClaimed={reloadCredits} />
        </View>
      )}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={C.accent} />
        </View>
      ) : spaces.length === 0 ? (
        // 空状态
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>从一个目标开始</Text>
          <Text style={styles.emptyText}>
            告诉我你想学什么,我会帮你规划一条专属路径,边学边答疑。
          </Text>
          <Pressable
            style={styles.primaryBtn}
            onPress={tryNewSpace}>
            <Text style={styles.primaryBtnText}>创建第一个学习空间</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[
            styles.list,
            { paddingBottom: insets.bottom + 24 },
          ]}>
          {spaces.map((s) => {
            const pct = s.total > 0 ? s.done / s.total : 0;
            return (
              <Pressable
                key={s.id}
                style={({ pressed }) => [styles.spaceCard, pressed && styles.pressed]}
                onPress={() => openSpace(s)}>
                <View style={styles.cardTop}>
                  <Text style={styles.spaceName} numberOfLines={1}>
                    {s.name}
                  </Text>
                  <Text style={styles.typeTag}>
                    {TYPE_LABEL[s.learningType] ?? s.learningType}
                  </Text>
                </View>

                <View style={styles.progressRow}>
                  <View style={styles.track}>
                    <View
                      style={[styles.fill, { width: `${Math.round(pct * 100)}%` }]}
                    />
                  </View>
                  <Text style={styles.progressText}>
                    {s.done}/{s.total}
                  </Text>
                </View>

                <Text style={styles.continueLine} numberOfLines={1}>
                  {s.finished
                    ? '✓ 已学完整个空间'
                    : s.nextUnitTitle
                      ? `继续学习 · ${s.nextUnitTitle}`
                      : '还没有单元'}
                </Text>
              </Pressable>
            );
          })}

          <Pressable
            style={({ pressed }) => [styles.newSpaceBtn, pressed && styles.pressed]}
            onPress={tryNewSpace}>
            <Text style={styles.newSpaceText}>＋ 新建学习空间</Text>
            <Text style={styles.newSpaceCost}>−50 积分</Text>
          </Pressable>

          <Text style={styles.costHint}>
            积分只花在建空间 50 · 生成单元 10 · 问 AI 1;阅读、提问记录不花积分。
          </Text>
        </ScrollView>
      )}

      <NewSpaceFlow
        visible={flowOpen}
        onClose={() => {
          setFlowOpen(false);
          reload();
        }}
        onOpenPath={() => {
          setPathSpaceId(null); // 最近创建的空间
          setPathOpen(true);
          reload();
        }}
      />
      <PathView
        visible={pathOpen}
        spaceId={pathSpaceId}
        onClose={() => {
          setPathOpen(false);
          reload();
        }}
        onOpenUnit={openUnitFromPath}
      />
      <ProfileView visible={profileOpen} onClose={() => setProfileOpen(false)} />
      <CreditsView
        visible={creditsOpen}
        onClose={() => {
          setCreditsOpen(false);
          reloadCredits();
        }}
      />
      {/* 邀请码应用成功轻提示（§6.2） */}
      {toast && (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}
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
    paddingVertical: 16,
  },
  wordmark: { fontSize: 22, fontWeight: '800', color: C.ink, letterSpacing: 1 },
  greeting: { fontSize: 13, color: C.inkSoft, marginTop: 2 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkinWrap: { paddingHorizontal: 18, paddingBottom: 6 },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: C.accentSoft,
    borderWidth: 1,
    borderColor: C.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '700', color: C.accent },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 34,
    gap: 12,
  },
  emptyTitle: { fontSize: 22, fontWeight: '700', color: C.ink },
  emptyText: {
    fontSize: 15,
    lineHeight: 23,
    color: C.inkSoft,
    textAlign: 'center',
  },

  list: {
    paddingHorizontal: 18,
    paddingTop: 6,
    gap: 14,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  spaceCard: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  pressed: { opacity: 0.85 },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  spaceName: { flex: 1, fontSize: 17, fontWeight: '700', color: C.ink },
  typeTag: {
    fontSize: 11,
    color: C.accent,
    backgroundColor: C.accentSoft,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    overflow: 'hidden',
  },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  track: {
    flex: 1,
    height: 7,
    borderRadius: 4,
    backgroundColor: C.track,
    overflow: 'hidden',
  },
  fill: { height: 7, borderRadius: 4, backgroundColor: C.accent },
  progressText: { fontSize: 12, color: C.inkSoft, fontWeight: '600' },
  continueLine: { fontSize: 13, color: C.inkSoft },

  primaryBtn: {
    backgroundColor: C.ink,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 24,
    alignItems: 'center',
    marginTop: 8,
  },
  primaryBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  newSpaceBtn: {
    borderWidth: 1,
    borderColor: C.accent,
    borderStyle: 'dashed',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 2,
  },
  newSpaceText: { color: C.accent, fontSize: 15, fontWeight: '700' },
  newSpaceCost: {
    color: C.accent,
    fontSize: 11,
    fontWeight: '700',
    backgroundColor: C.accentSoft,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginTop: 6,
    overflow: 'hidden',
  },
  costHint: {
    fontSize: 12,
    color: C.inkFaint,
    lineHeight: 18,
    marginTop: 4,
    textAlign: 'center',
  },

  limitBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 30,
  },
  limitCard: {
    backgroundColor: C.bg,
    borderRadius: 18,
    padding: 24,
    gap: 10,
    maxWidth: 380,
    width: '100%',
  },
  limitTitle: { fontSize: 18, fontWeight: '700', color: C.ink },
  limitText: { fontSize: 15, lineHeight: 23, color: C.inkSoft },
  limitBtn: {
    backgroundColor: C.ink,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 8,
  },
  limitBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  toast: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 48,
    backgroundColor: 'rgba(28,31,38,0.94)',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  toastText: { color: '#fff', fontSize: 14, fontWeight: '600' },
});
