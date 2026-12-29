import FontAwesome from '@expo/vector-icons/FontAwesome';
import { Image } from 'expo-image';
import { useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/typography';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { font, fonts, useColors } from '@/constants/theme';
import { StampCluster } from '@/components/journal';
import { useAccessibility } from '@/lib/accessibility';


export function RoamieMark({ size = 42 }: { size?: number }) {
  return <Image source={require('../../assets/brand/roamie-mark.png')} style={{ width: size, height: size }} accessible={false} />;
}

export function BrandHeader() {
  const c = useColors();
  return <View accessible accessibilityLabel="Roamie, your travel mate" style={styles.wordmark}>
    <RoamieMark />
    <Text style={{ color: c.text, fontSize: 25, fontFamily: fonts.serif }}>roamie<Text style={{ color: c.accent }}>.</Text></Text>
  </View>;
}

export function TravelHero() {
  const c = useColors();
  return <View style={[styles.hero, { backgroundColor: c.paper }]}><StampCluster height={170} /></View>;
}

export function TravelLoading({ children }: { children?: ReactNode }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { reducedMotion, screenReader } = useAccessibility();
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    let live = true;
    let animation: Animated.CompositeAnimation | undefined;
    progress.setValue(0);
    if (!reducedMotion && !screenReader) {
      void AccessibilityInfo.isReduceMotionEnabled().then(reduce => {
        if (!live || reduce) return;
        animation = Animated.loop(Animated.sequence([
          Animated.timing(progress, { toValue: 1, duration: 2200, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
          Animated.timing(progress, { toValue: 0, duration: 2200, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        ]));
        animation.start();
      }).catch(() => {});
    }
    return () => { live = false; animation?.stop(); };
  }, [progress, reducedMotion, screenReader]);
  return <ScrollView contentContainerStyle={[styles.loading, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 32 }]} onLayout={() => { void import('expo-splash-screen').then(splash => splash.hideAsync()); }} style={{ backgroundColor: c.background }} testID="startup-content">
    <BrandHeader />
    <View accessible accessibilityRole="progressbar" accessibilityLabel="Getting Roamie ready" accessibilityState={{ busy: true }} style={styles.loadingCenter}>
      <RoamieMark size={112} />
      <Text style={[font.title, { color: c.text, textAlign: 'center' }]}>Your next chapter awaits.</Text>
      <Text style={[font.body, { color: c.muted }]}>Getting Roamie ready</Text>
      <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.transport, { borderColor: c.border }]}>
        {(['plane', 'car', 'train'] as const).map((name, index) => <Animated.View key={name} style={{ transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-7, 7] }) }, { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [0, index === 0 ? -10 : 0] }) }] }}><FontAwesome name={name} size={25} color={c.accent} /></Animated.View>)}
      </View>
    </View>
    <View style={{ gap: 20 }}><Text style={[font.caption, { color: c.muted, textAlign: 'center' }]}>A little less planning. A lot more exploring.</Text>{children}</View>
  </ScrollView>;
}

const styles = StyleSheet.create({
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  hero: { borderRadius: 26, paddingVertical: 12, overflow: 'hidden' },
  loading: { flexGrow: 1, paddingHorizontal: 28 },
  loadingCenter: { flex: 1, minHeight: 320, alignItems: 'center', justifyContent: 'center', gap: 22 },
  transport: { marginTop: 12, padding: 20, flexDirection: 'row', gap: 34, borderBottomWidth: 1 },
});
