import { BOARD_IMAGE_ID, defaultBlocks, parseBlocks, upgradeLayout, type BoardBlock, type BoardReveal, type BoardWidget } from './board-layout';

/** 得獎看板上的一個獎項；winnerName 是 null 表示還沒抽出 */
export interface BoardPrize {
  no: number;
  name: string;
  winnerName: string | null;
  /** 看板設定不顯示部門時一律是 null */
  winnerDept: string | null;
  /** 領獎時間；有得獎人但這裡是 null 表示待領獎 */
  at: number | null;
}

export interface BoardStation {
  id: string;
  name: string;
  /** 現場抽：得獎人就是領獎紀錄上的人；false 是事先指定得獎人 */
  draw: boolean;
  prizes: BoardPrize[];
}

export interface BoardData {
  event: { name: string };
  /** 演練期間領獎狀態看演練紀錄，畫面上標示「演練」；事先填好的得獎人不分演練與正式 */
  rehearsal: boolean;
  stations: BoardStation[];
  theme: BoardTheme;
}

export interface BoardLink {
  token: string | null;
  /** 已經發布、電視上正在用的 */
  theme: BoardTheme;
  /** 還沒發布的草稿 */
  draft: BoardTheme | null;
  /** 存草稿或發布時要帶回去，跟目前的不一樣表示有別人先存了 */
  rev: number;
  /** 這場活動上傳過的輪播圖片 */
  images: string[];
  /** 這場活動上傳過的背景圖 */
  backgrounds: string[];
}

/** 看板連結上的隨機碼 */
export const BOARD_TOKEN = /^[A-Za-z0-9_-]{32}$/;
export const BOARD_POLL_MS = 3000;
/** 看板連著即時通知時的補救檢查間隔 */
export const BOARD_LIVE_POLL_MS = 30_000;

/** 看板外觀：先選主題，再微調顏色、文字、Logo 與版面 */
export const BOARD_PRESETS = {
  xmas: { ink: '#4A2318', label: '耶誕歡樂', bg: '#FFF4E3', primary: '#C8102E', accent: '#319DA7', highlight: '#F6C445', flags: ['#D7263D', '#F6C445', '#1F7A4D', '#F28FA8'] },
  redgold: { ink: '#3A0A0A', label: '尾牙紅金', bg: '#5C0A0F', primary: '#C8102E', accent: '#B07D12', highlight: '#FFD24A', flags: ['#C8102E', '#FFD24A', '#B07D12', '#FFF1C1'] },
  brand: { ink: '#12343A', label: '企業藍綠', bg: '#EAF6F7', primary: '#319DA7', accent: '#006C9A', highlight: '#FFE08A', flags: ['#319DA7', '#006C9A', '#FFE08A', '#FFFFFF'] },
  simple: { ink: '#222222', label: '簡約', bg: '#F4F4F4', primary: '#2B2B2B', accent: '#5A5A5A', highlight: '#FFD24A', flags: ['#2B2B2B', '#5A5A5A', '#9A9A9A', '#D0D0D0'] },
} as const;
export type BoardPreset = keyof typeof BOARD_PRESETS;
export type BoardScale = 'normal' | 'large';

export interface BoardBackground {
  /** board_images 的 id */
  image: string;
  /** cover 鋪滿、裁掉多的邊；contain 完整顯示、不夠的地方露出背景色 */
  fit: 'cover' | 'contain';
  /** 蓋上幾 % 的背景色，讓圖變淡 */
  dim: number;
}
export const BACKGROUND_DIM_MAX = 80;

export interface BoardTheme {
  /** 版面格式的版本；2 是格子 */
  v: 2;
  preset: BoardPreset;
  /** 空白時用活動名稱 */
  title: string;
  subtitle: string;
  bg: string;
  /** 大字報的底色 */
  primary: string;
  /** 清單卡片的框線與編號色 */
  accent: string;
  showDept: boolean;
  /** 還沒領獎的人標示「待領獎」；隔幾天才領獎的活動可以關掉 */
  showPending: boolean;
  blocks: BoardBlock[];
  background: BoardBackground | null;
  reveal: BoardReveal;
  scale: BoardScale;
  /** data URL；null 表示不放 Logo */
  logo: string | null;
}

export const presetTheme = (preset: BoardPreset): BoardTheme => {
  const p = BOARD_PRESETS[preset];
  return { v: 2, preset, title: '', subtitle: '', bg: p.bg, primary: p.primary, accent: p.accent, showDept: true, showPending: true, blocks: defaultBlocks(preset !== 'simple'), background: null, reveal: 'none', scale: 'normal', logo: null };
};
export const DEFAULT_BOARD_THEME = presetTheme('xmas');

export const BOARD_TITLE_MAX = 40;
export const BOARD_SUBTITLE_MAX = 60;
/** Logo 檔案上限，存成 base64 後約 1.37 倍 */
export const BOARD_LOGO_MAX_BYTES = 200 * 1024;
const LOGO = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

function parseBackground(v: unknown): BoardBackground | null | undefined {
  if (v === undefined || v === null) return null;
  const { image, fit, dim } = v as Record<string, unknown>;
  if (typeof image !== 'string' || !BOARD_IMAGE_ID.test(image) || (fit !== 'cover' && fit !== 'contain')) return undefined;
  if (typeof dim !== 'number' || !Number.isInteger(dim) || dim < 0 || dim > BACKGROUND_DIM_MAX) return undefined;
  return { image, fit, dim };
}

/** 檢查外觀設定，不合法時回傳錯誤訊息；舊格式先換成格子再檢查 */
export function parseBoardTheme(v: unknown): { ok: true; theme: BoardTheme } | { ok: false; message: string; block?: number } {
  if (!v || typeof v !== 'object') return { ok: false, message: '看板外觀設定格式不對' };
  const t = upgradeLayout(v as Record<string, unknown>);
  if (t.v !== 2) return { ok: false, message: '看板外觀設定格式不對' };
  if (typeof t.preset !== 'string' || !Object.hasOwn(BOARD_PRESETS, t.preset)) return { ok: false, message: '請選擇主題' };
  if (typeof t.title !== 'string' || t.title.trim().length > BOARD_TITLE_MAX) return { ok: false, message: `看板標題最多 ${BOARD_TITLE_MAX} 個字` };
  if (typeof t.subtitle !== 'string' || t.subtitle.trim().length > BOARD_SUBTITLE_MAX) return { ok: false, message: `副標題最多 ${BOARD_SUBTITLE_MAX} 個字` };
  for (const k of ['bg', 'primary', 'accent'] as const) {
    if (typeof t[k] !== 'string' || !HEX.test(t[k])) return { ok: false, message: '顏色格式不對' };
  }
  if (typeof t.showDept !== 'boolean') return { ok: false, message: '看板外觀設定格式不對' };
  // 舊設定沒有這一欄，照原本的樣子顯示
  const showPending = t.showPending ?? true;
  if (typeof showPending !== 'boolean') return { ok: false, message: '看板外觀設定格式不對' };
  const blocks = parseBlocks(t.blocks);
  if (!blocks.ok) return blocks;
  const background = parseBackground(t.background);
  if (background === undefined) return { ok: false, message: '背景圖設定格式不對' };
  if (!['none', 'fullscreen', 'roll'].includes(t.reveal as string)) return { ok: false, message: '請選擇得獎揭曉效果' };
  if (!['normal', 'large'].includes(t.scale as string)) return { ok: false, message: '請選擇字體大小' };
  if (t.logo !== null && (typeof t.logo !== 'string' || !LOGO.test(t.logo))) return { ok: false, message: 'Logo 只能是 PNG、JPG、WebP 或 SVG 圖片' };
  if (typeof t.logo === 'string' && Math.floor((t.logo.length - t.logo.indexOf(',') - 1) * 3 / 4) > BOARD_LOGO_MAX_BYTES) {
    return { ok: false, message: 'Logo 檔案太大，請小於 200KB' };
  }
  return {
    ok: true,
    theme: {
      v: 2, preset: t.preset as BoardPreset, title: t.title.trim(), subtitle: t.subtitle.trim(),
      bg: (t.bg as string).toUpperCase(), primary: (t.primary as string).toUpperCase(), accent: (t.accent as string).toUpperCase(),
      showDept: t.showDept, showPending, blocks: blocks.value, background, reveal: t.reveal as BoardReveal, scale: t.scale as BoardScale, logo: t.logo as string | null,
    },
  };
}

/** 讀資料庫裡存的設定；沒設定或壞掉時用預設 */
export function storedBoardTheme(json: string | null): BoardTheme {
  if (!json) return DEFAULT_BOARD_THEME;
  try {
    const r = parseBoardTheme(JSON.parse(json));
    return r.ok ? r.theme : DEFAULT_BOARD_THEME;
  } catch {
    return DEFAULT_BOARD_THEME;
  }
}

const lum = (hex: string) => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
/** 文字色在底色上看不清楚時（對比不到 min），改用深色或白色裡比較清楚的那個 */
export const readable = (fg: string, bg: string, min = 4.5, dark = '#2A1A14') =>
  contrast(fg, bg) >= min ? fg : contrast(dark, bg) >= contrast('#FFFFFF', bg) ? dark : '#FFFFFF';

/** 拿掉已經刪除的圖片；背景圖不在了就變回沒有背景圖，圖片輪播變空時保留元件（看板上會跳過），設定才能照常儲存 */
export function withImages(t: BoardTheme, exists: Set<string>): BoardTheme {
  return {
    ...t,
    background: t.background && exists.has(t.background.image) ? t.background : null,
    blocks: t.blocks.map(b => ({
      ...b,
      widgets: b.widgets.map((w): BoardWidget => (w.type === 'images' ? { ...w, ids: w.ids.filter(id => exists.has(id)) } : w)),
    })),
  };
}
