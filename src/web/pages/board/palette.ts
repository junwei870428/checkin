import { keyframes } from '@mui/material/styles';
import { createContext, useContext } from 'react';
import { BOARD_PRESETS, DEFAULT_BOARD_THEME, contrast, readable, type BoardTheme } from '../../../shared/board';

/** 兩個顏色依比例混合，w 是 b 的比例 */
const mix = (a: string, b: string, w: number) =>
  `#${[1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - w) + parseInt(b.slice(i, i + 2), 16) * w).toString(16).padStart(2, '0')).join('')}`;

/** 由外觀設定算出畫面上每個地方用的顏色與字級倍率 */
export function palette(t: BoardTheme) {
  const p = BOARD_PRESETS[t.preset];
  const heroText = readable('#FFFFFF', t.primary);
  return {
    s: t.scale === 'large' ? 1.2 : 1,
    bg: t.bg,
    /** 有背景圖時，直接寫在畫面上的字要墊的底色；沒有背景圖就不用墊 */
    plate: t.background ? `${t.bg}E6` : undefined,
    ink: readable(p.ink, t.bg),
    title: readable(t.primary, t.bg, 3),
    primary: t.primary,
    heroText,
    // 獎號與部門用淡化的亮色點綴；跟大字報底色太接近時改用一般文字色
    heroAccent: readable(mix(p.highlight, '#FFFFFF', 0.4), t.primary, 3, heroText),
    heroSub: readable(mix(p.highlight, '#FFFFFF', 0.55), t.primary, 3, heroText),
    pill: p.highlight,
    pillText: readable(p.ink, p.highlight),
    giftBox: contrast(t.bg, t.primary) >= 2 ? t.bg : heroText,
    cardInk: p.ink,
    accent: t.accent,
    badgeText: readable('#FFFFFF', t.accent, 3),
    // 得獎人姓名用清單色再壓深一點
    winner: readable(mix(t.accent, p.ink, 0.25), '#FFFFFF', 3, p.ink),
    flags: p.flags,
    glow: keyframes`0%, 100% { box-shadow: 0 0 0 0 ${t.primary}00 } 50% { box-shadow: 0 0 0 6px ${t.primary}59 }`,
  };
}
export type Palette = ReturnType<typeof palette>;
export const Pal = createContext<Palette>(palette(DEFAULT_BOARD_THEME));
export const usePal = () => useContext(Pal);
/** 手機直向排列（不縮放）時是 true */
export const Stacked = createContext(false);
export const useStacked = () => useContext(Stacked);
/** 字級乘上「字體加大」的倍率 */
export const f = (px: number, s: number) => Math.round(px * s);
