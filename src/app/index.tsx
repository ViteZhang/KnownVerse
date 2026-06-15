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

import { GraduationView } from '@/components/graduation-view';
import { NewSpaceFlow } from '@/components/new-space-flow';
import { PathView } from '@/components/path-view';
import { ProfileView } from '@/components/profile-view';
import { ensureTestSession } from '@/lib/auth';
import { setCurrentUnitId } from '@/lib/current-unit';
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
  const [gradOpen, setGradOpen] = useState(false);
  const [gradSpaceId, setGradSpaceId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    await ensureTestSession();
    const res = await fetchSpacesOverview();
    setSpaces(res.spaces);
    setLoading(false);
  }, []);

  // 进入/回到首页都刷新(标记学完后进度能更新)。
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  const openSpace = (s: SpaceCard) => {
    if (s.finished) {
      // 已学完 → 结业页
      setGradSpaceId(s.id);
      setGradOpen(true);
    } else {
      setPathSpaceId(s.id);
      setPathOpen(true);
    }
  };

  const openUnitFromPath = (unitId: string) => {
    setCurrentUnitId(unitId);
    setPathOpen(false);
    setTimeout(() => router.push('/unit'), 200);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* 顶栏 */}
      <View style={styles.topbar}>
        <View>
          <Text style={styles.wordmark}>学径</Text>
          <Text style={styles.greeting}>继续你的学习</Text>
        </View>
        <Pressable
          style={styles.avatar}
          hitSlop={8}
          onPress={() => setProfileOpen(true)}>
          <Text style={styles.avatarText}>我</Text>
        </Pressable>
      </View>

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
            onPress={() => setFlowOpen(true)}>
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
            onPress={() => setFlowOpen(true)}>
            <Text style={styles.newSpaceText}>＋ 新建学习空间</Text>
          </Pressable>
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
      <GraduationView
        visible={gradOpen}
        spaceId={gradSpaceId}
        onClose={() => {
          setGradOpen(false);
          reload();
        }}
        onNewSpace={() => setFlowOpen(true)}
      />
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
    backgroundColor: C.accent,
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
});
