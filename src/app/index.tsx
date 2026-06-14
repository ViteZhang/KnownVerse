import * as Device from 'expo-device';
import { router } from 'expo-router';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AnimatedIcon } from '@/components/animated-icon';
import { HintRow } from '@/components/hint-row';
import { NewSpaceFlow } from '@/components/new-space-flow';
import { PathView } from '@/components/path-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { WebBadge } from '@/components/web-badge';
import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { setCurrentUnitId } from '@/lib/current-unit';
import { isSupabaseConfigured, supabaseUrlForDisplay } from '@/lib/supabase';

function getDevMenuHint() {
  if (Platform.OS === 'web') {
    return <ThemedText type="small">use browser devtools</ThemedText>;
  }
  if (Device.isDevice) {
    return (
      <ThemedText type="small">
        shake device or press <ThemedText type="code">m</ThemedText> in terminal
      </ThemedText>
    );
  }
  const shortcut = Platform.OS === 'android' ? 'cmd+m (or ctrl+m)' : 'cmd+d';
  return (
    <ThemedText type="small">
      press <ThemedText type="code">{shortcut}</ThemedText>
    </ThemedText>
  );
}

export default function HomeScreen() {
  const [flowOpen, setFlowOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);

  const openUnitFromPath = (unitId: string) => {
    setCurrentUnitId(unitId);
    setPathOpen(false);
    setTimeout(() => router.navigate('/unit'), 250);
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ThemedView style={styles.heroSection}>
          <AnimatedIcon />
          <ThemedText type="title" style={styles.title}>
            Welcome to&nbsp;Expo
          </ThemedText>
        </ThemedView>

        <Pressable
          style={({ pressed }) => [styles.newSpaceBtn, pressed && styles.pressed]}
          onPress={() => setFlowOpen(true)}>
          <ThemedText style={styles.newSpaceBtnText}>＋ 新建学习空间</ThemedText>
        </Pressable>

        <Pressable
          style={({ pressed }) => [styles.pathBtn, pressed && styles.pressed]}
          onPress={() => setPathOpen(true)}>
          <ThemedText style={styles.pathBtnText}>我的学习路径</ThemedText>
        </Pressable>

        <ThemedText type="code" style={styles.code}>
          get started
        </ThemedText>

        <ThemedView type="backgroundElement" style={styles.stepContainer}>
          <HintRow
            title="Try editing"
            hint={<ThemedText type="code">src/app/index.tsx</ThemedText>}
          />
          <HintRow title="Dev tools" hint={getDevMenuHint()} />
          <HintRow
            title="Fresh start"
            hint={<ThemedText type="code">npm run reset-project</ThemedText>}
          />
        </ThemedView>

        <ThemedView type="backgroundElement" style={styles.stepContainer}>
          <HintRow
            title="Supabase"
            hint={
              <ThemedText type="small">
                {isSupabaseConfigured ? '✅ 已配置' : '⚠️ 未配置 .env'}
              </ThemedText>
            }
          />
          <HintRow
            title="URL"
            hint={
              <ThemedText type="code">
                {supabaseUrlForDisplay || '(empty)'}
              </ThemedText>
            }
          />
        </ThemedView>

        {Platform.OS === 'web' && <WebBadge />}
      </SafeAreaView>

      <NewSpaceFlow
        visible={flowOpen}
        onClose={() => setFlowOpen(false)}
        onOpenPath={() => setPathOpen(true)}
      />
      <PathView
        visible={pathOpen}
        onClose={() => setPathOpen(false)}
        onOpenUnit={openUnitFromPath}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    flexDirection: 'row',
  },
  safeArea: {
    flex: 1,
    paddingHorizontal: Spacing.four,
    alignItems: 'center',
    gap: Spacing.three,
    paddingBottom: BottomTabInset + Spacing.three,
    maxWidth: MaxContentWidth,
  },
  heroSection: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    paddingHorizontal: Spacing.four,
    gap: Spacing.four,
  },
  title: {
    textAlign: 'center',
  },
  newSpaceBtn: {
    alignSelf: 'stretch',
    backgroundColor: '#B0701A',
    borderRadius: Spacing.three,
    paddingVertical: Spacing.three,
    alignItems: 'center',
  },
  newSpaceBtnText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  pathBtn: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderColor: '#B0701A',
    borderRadius: Spacing.three,
    paddingVertical: Spacing.three,
    alignItems: 'center',
  },
  pathBtnText: {
    color: '#B0701A',
    fontSize: 15,
    fontWeight: '700',
  },
  pressed: { opacity: 0.8 },
  code: {
    textTransform: 'uppercase',
  },
  stepContainer: {
    gap: Spacing.three,
    alignSelf: 'stretch',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.four,
    borderRadius: Spacing.four,
  },
});
