// 得獎看板的版型與元件：先選版型（最多 3 個區塊），每個區塊放一個或多個元件，多個時輪流顯示

export const BOARD_LAYOUTS = {
  split23: { label: '左右 2:3', zones: ['左', '右'], cols: 'minmax(0, 2fr) minmax(0, 3fr)', rows: 'minmax(0, 1fr)', areas: '"a b"' },
  split11: { label: '左右 1:1', zones: ['左', '右'], cols: 'repeat(2, minmax(0, 1fr))', rows: 'minmax(0, 1fr)', areas: '"a b"' },
  single: { label: '單區', zones: ['整個畫面'], cols: 'minmax(0, 1fr)', rows: 'minmax(0, 1fr)', areas: '"a"' },
  topBottom: { label: '上大下小', zones: ['上', '下'], cols: 'minmax(0, 1fr)', rows: 'minmax(0, 3fr) minmax(0, 1fr)', areas: '"a" "b"' },
  mainSide: { label: '左大，右邊上下', zones: ['左', '右上', '右下'], cols: 'minmax(0, 3fr) minmax(0, 2fr)', rows: 'repeat(2, minmax(0, 1fr))', areas: '"a b" "a c"' },
  three: { label: '三欄', zones: ['左', '中', '右'], cols: 'repeat(3, minmax(0, 1fr))', rows: 'minmax(0, 1fr)', areas: '"a b c"' },
} as const;
export type BoardLayoutId = keyof typeof BOARD_LAYOUTS;
export const ZONE_AREAS = ['a', 'b', 'c'] as const;

export type BoardWidget =
  | { type: 'hero' }
  | { type: 'list' }
  | { type: 'stats' }
  | { type: 'clock' }
  | { type: 'images'; ids: string[]; seconds: number }
  | { type: 'notice'; title: string; text: string }
  | { type: 'countdown'; label: string; at: number; done: string }
  | { type: 'qr'; url: string; caption: string };
export type BoardWidgetType = BoardWidget['type'];

export const WIDGET_LABELS: Record<BoardWidgetType, string> = {
  hero: '最新得獎大字報',
  list: '得獎清單',
  images: '圖片輪播',
  notice: '文字公告',
  countdown: '倒數計時',
  clock: '時鐘',
  qr: 'QR Code',
  stats: '獎項統計',
};

export interface BoardZone {
  widgets: BoardWidget[];
  /** 區塊裡有多個元件時，每個停幾秒 */
  seconds: number;
}

/** 有人新得獎時：不打斷、全螢幕恭喜、先跑名字再揭曉 */
export type BoardReveal = 'none' | 'fullscreen' | 'roll';
export const REVEAL_LABELS: Record<BoardReveal, string> = { none: '不打斷', fullscreen: '全螢幕恭喜', roll: '跑名字後揭曉' };

export const BOARD_IMAGE_ID = /^[A-Za-z0-9_-]{16}$/;
export const BOARD_IMAGES_MAX = 12;
export const BOARD_IMAGE_MAX_BYTES = 200 * 1024;
export const ZONE_WIDGETS_MAX = 6;
export const TICKER_MAX = 200;
export const NOTICE_TITLE_MAX = 30;
export const NOTICE_TEXT_MAX = 200;
export const SHORT_TEXT_MAX = 30;
export const QR_URL_MAX = 500;

export const newWidget = (type: BoardWidgetType): BoardWidget => {
  switch (type) {
    case 'images': return { type, ids: [], seconds: 8 };
    case 'notice': return { type, title: '', text: '' };
    case 'countdown': return { type, label: '', at: 0, done: '時間到！' };
    case 'qr': return { type, url: '', caption: '' };
    default: return { type };
  }
};

const DEFAULT_WIDGETS: BoardWidgetType[] = ['hero', 'list', 'stats'];
export const defaultZones = (layout: BoardLayoutId): BoardZone[] =>
  BOARD_LAYOUTS[layout].zones.map((_, i) => ({ widgets: [newWidget(layout === 'single' ? 'hero' : DEFAULT_WIDGETS[i]!)], seconds: 15 }));

/** 換版型時保留原本各區的元件，多出來的區塊放預設元件，少掉的區塊捨棄 */
export const changeLayout = (zones: BoardZone[], layout: BoardLayoutId): BoardZone[] =>
  defaultZones(layout).map((z, i) => zones[i] ?? z);

type R<T> = { ok: true; value: T } | { ok: false; message: string };
const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length <= max;
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function parseWidget(v: unknown, where: string): R<BoardWidget> {
  if (!v || typeof v !== 'object') return fail(`${where}的元件格式不對`);
  const w = v as Record<string, unknown>;
  switch (w.type) {
    case 'hero': case 'list': case 'stats': case 'clock':
      return { ok: true, value: { type: w.type } };
    case 'images': {
      if (!Array.isArray(w.ids) || w.ids.length === 0) return fail(`${where}的圖片輪播至少要放一張圖片`);
      if (w.ids.length > BOARD_IMAGES_MAX || !w.ids.every(x => typeof x === 'string' && BOARD_IMAGE_ID.test(x))) return fail(`${where}的圖片輪播格式不對`);
      if (!int(w.seconds, 3, 60)) return fail(`${where}的圖片每張停留秒數要在 3～60 秒之間`);
      return { ok: true, value: { type: 'images', ids: [...new Set(w.ids as string[])], seconds: w.seconds } };
    }
    case 'notice': {
      if (!str(w.title, NOTICE_TITLE_MAX)) return fail(`${where}的公告標題最多 ${NOTICE_TITLE_MAX} 個字`);
      if (!str(w.text, NOTICE_TEXT_MAX)) return fail(`${where}的公告內容最多 ${NOTICE_TEXT_MAX} 個字`);
      if (!w.title.trim() && !w.text.trim()) return fail(`${where}的文字公告請填標題或內容`);
      return { ok: true, value: { type: 'notice', title: w.title.trim(), text: w.text.trim() } };
    }
    case 'countdown': {
      if (!str(w.label, SHORT_TEXT_MAX)) return fail(`${where}的倒數說明最多 ${SHORT_TEXT_MAX} 個字`);
      if (!str(w.done, SHORT_TEXT_MAX)) return fail(`${where}的倒數結束文字最多 ${SHORT_TEXT_MAX} 個字`);
      if (!int(w.at, 1, 8.64e15)) return fail(`${where}的倒數計時請設定目標時間`);
      return { ok: true, value: { type: 'countdown', label: w.label.trim(), at: w.at, done: w.done.trim() } };
    }
    case 'qr': {
      if (typeof w.url !== 'string' || !/^https?:\/\/\S+$/.test(w.url.trim()) || w.url.trim().length > QR_URL_MAX) return fail(`${where}的 QR Code 請填 http:// 或 https:// 開頭的網址`);
      if (!str(w.caption, SHORT_TEXT_MAX)) return fail(`${where}的 QR Code 說明最多 ${SHORT_TEXT_MAX} 個字`);
      return { ok: true, value: { type: 'qr', url: w.url.trim(), caption: w.caption.trim() } };
    }
    default:
      return fail(`${where}有不認得的元件`);
  }
}

/** 檢查版型、各區元件、跑馬燈與揭曉效果 */
export function parseBoardLayout(t: Record<string, unknown>): R<{ layout: BoardLayoutId; zones: BoardZone[]; ticker: string; reveal: BoardReveal }> {
  if (typeof t.layout !== 'string' || !Object.hasOwn(BOARD_LAYOUTS, t.layout)) return fail('請選擇版型');
  const layout = t.layout as BoardLayoutId;
  const names = BOARD_LAYOUTS[layout].zones;
  if (!Array.isArray(t.zones) || t.zones.length !== names.length) return fail('區塊數量跟版型不符');
  const zones: BoardZone[] = [];
  for (const [i, z] of (t.zones as unknown[]).entries()) {
    const where = `「${names[i]}」區`;
    if (!z || typeof z !== 'object') return fail(`${where}格式不對`);
    const { widgets, seconds } = z as Record<string, unknown>;
    if (!Array.isArray(widgets) || widgets.length === 0) return fail(`${where}至少要放一個元件`);
    if (widgets.length > ZONE_WIDGETS_MAX) return fail(`${where}最多放 ${ZONE_WIDGETS_MAX} 個元件`);
    if (!int(seconds, 5, 300)) return fail(`${where}的輪播秒數要在 5～300 秒之間`);
    const list: BoardWidget[] = [];
    for (const w of widgets) {
      const r = parseWidget(w, where);
      if (!r.ok) return r;
      list.push(r.value);
    }
    zones.push({ widgets: list, seconds });
  }
  if (!str(t.ticker, TICKER_MAX)) return fail(`跑馬燈最多 ${TICKER_MAX} 個字`);
  if (!['none', 'fullscreen', 'roll'].includes(t.reveal as string)) return fail('請選擇得獎揭曉效果');
  return { ok: true, value: { layout, zones, ticker: t.ticker.trim(), reveal: t.reveal as BoardReveal } };
}

/** #31 舊格式的版面（both／list／hero）換成新的版型 */
export function upgradeLegacyLayout(t: Record<string, unknown>): Record<string, unknown> {
  if (t.layout !== 'both' && t.layout !== 'list' && t.layout !== 'hero') return t;
  const zones: BoardZone[] = t.layout === 'both'
    ? [{ widgets: [{ type: 'hero' }], seconds: 15 }, { widgets: [{ type: 'list' }], seconds: 15 }]
    : [{ widgets: [{ type: t.layout }], seconds: 15 }];
  return { ...t, layout: t.layout === 'both' ? 'split23' : 'single', zones, ticker: '', reveal: 'none' };
}

