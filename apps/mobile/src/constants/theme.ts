import { Platform, type ViewStyle } from 'react-native';

import { useAccessibility, useAppColorScheme } from '@/lib/accessibility';

// Journal palette: aubergine ink, plum accent, citron marker, lavender paper.
const palette = {
  light: {
    text: '#2B1433',
    muted: '#5C5363',
    faint: '#675D6E',
    background: '#FBF8FC',
    surface: '#FFFFFF',
    card: '#F1EAF6',
    border: '#E5DAEA',
    accent: '#6A2F7A',
    accentSoft: '#F0E8F3',
    onAccent: '#FFFFFF',
    sun: '#E5F263',
    onSun: '#2B1433',
    warn: '#9A4A12',
    warnSoft: '#FBEBDD',
    danger: '#B8321C',
    dangerSoft: '#F9E2DC',
    paper: '#F1EAF6',
    paperLine: '#DCCDE5',
    mark: '#E5F263',
    plum2: '#8A4B9B',
    fern: '#23704B',
    fernSoft: '#DDEFE4',
  },
  dark: {
    text: '#F4ECF6',
    muted: '#CDBBD4',
    faint: '#BBA9C3',
    background: '#17111A',
    surface: '#221A26',
    card: '#2C2231',
    border: '#3D3242',
    accent: '#D7A6E6',
    accentSoft: '#3A2A41',
    onAccent: '#2B1433',
    sun: '#E5F263',
    onSun: '#2B1433',
    warn: '#F0A35E',
    warnSoft: '#3A2614',
    danger: '#F2836F',
    dangerSoft: '#3E1C16',
    paper: '#261D2A',
    paperLine: '#3A2E3F',
    mark: '#E5F263',
    plum2: '#C08AD2',
    fern: '#7CCB9E',
    fernSoft: '#1E3327',
  },
} as const;

export type Colors = { [K in keyof typeof palette.light]: string };

export function useColors(): Colors {
  const dark = useAppColorScheme() === 'dark';
  const { highContrast } = useAccessibility();
  const base = palette[dark ? 'dark' : 'light'];
  return highContrast ? { ...base, text: dark ? '#FFFFFF' : '#000000', muted: dark ? '#F2F4F7' : '#344054', faint: dark ? '#D0D5DD' : '#475467', border: dark ? '#D0D5DD' : '#475467' } : base;
}

export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;
export const radius = { sm: 12, md: 16, lg: 24, pill: 999 } as const;
export const touch = 48;

export const fonts = { serif: 'YoungSerif_400Regular', hand: 'Caveat_600SemiBold' } as const;

export const font = {
  largeTitle: { fontSize: 30, lineHeight: 36, fontFamily: fonts.serif, fontWeight: '400', letterSpacing: -0.4 },
  title: { fontSize: 22, lineHeight: 28, fontFamily: fonts.serif, fontWeight: '400', letterSpacing: -0.2 },
  hand: { fontSize: 20, lineHeight: 24, fontFamily: fonts.hand, fontWeight: '400' },
  headline: { fontSize: 17, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22 },
  caption: { fontSize: 13, lineHeight: 18 },
  // Small labels are handwritten notes in the margin, not all-caps.
  overline: { fontSize: 18, lineHeight: 22, fontFamily: fonts.hand, fontWeight: '400' },
} as const;

export const lift: Pick<ViewStyle, 'shadowColor' | 'shadowOpacity' | 'shadowRadius' | 'shadowOffset' | 'elevation'> = Platform.select({
  ios: { shadowColor: '#2B1433', shadowOpacity: 0.05, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } },
  default: { elevation: 1 },
});
