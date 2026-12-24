// 得獎看板的版面：畫面切成 24×18 格，每一塊佔幾格由承辦人拖拉決定，不能重疊
// 一塊裡可以放好幾個元件，多個時輪流顯示。標題、彩旗、跑馬燈也都是元件

/** 1920×1080 上每格是 80×60 */
export const GRID_COLS = 24;
export const GRID_ROWS = 18;

export type BoardWidget =
  | { type: 'title'; align: 'left' | 'center' }
  | { type: 'count' }
  | { type: 'bunting' }
  | { type: 'ticker'; text: string }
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
  title: '標題與 Logo',
  count: '已抽出幾項',
  bunting: '彩旗',
  ticker: '跑馬燈',
  hero: '最新得獎大字報',
  list: '得獎清單',
  images: '圖片輪播',
  notice: '文字公告',
  countdown: '倒數計時',
  clock: '時鐘',
  qr: 'QR Code',
  stats: '獎項統計',
};

/** 元件的最小尺寸與剛加入時的尺寸，[寬, 高] 格數。最小尺寸只在編輯畫面擋，舊看板轉過來比較小的照樣顯示 */
export const WIDGET_SIZES: Record<BoardWidgetType, { min: [number, number]; size: [number, number] }> = {
  title: { min: [6, 2], size: [18, 2] },
  count: { min: [4, 1], size: [6, 2] },
  bunting: { min: [4, 1], size: [24, 1] },
  ticker: { min: [8, 1], size: [24, 1] },
  hero: { min: [7, 7], size: [10, 13] },
  list: { min: [6, 4], size: [14, 13] },
  images: { min: [4, 4], size: [12, 8] },
  notice: { min: [6, 4], size: [10, 7] },
  countdown: { min: [6, 4], size: [10, 5] },
  clock: { min: [4, 3], size: [8, 5] },
  qr: { min: [5, 6], size: [7, 8] },
  stats: { min: [6, 5], size: [10, 7] },
};

export interface GridRect {
  /** 從第幾欄、第幾列開始，從 0 算 */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoardBlock extends GridRect {
  widgets: BoardWidget[];
  /** 有多個元件時，每個停幾秒 */
  seconds: number;
}

/** 有人新得獎時：不打斷、全螢幕恭喜、先跑名字再揭曉 */
export type BoardReveal = 'none' | 'fullscreen' | 'roll';
export const REVEAL_LABELS: Record<BoardReveal, string> = { none: '不打斷', fullscreen: '全螢幕恭喜', roll: '跑名字後揭曉' };

export const BOARD_IMAGE_ID = /^[A-Za-z0-9_-]{16}$/;
/** 輪播圖與背景圖各自的張數與檔案上限 */
export const BOARD_IMAGE_LIMITS = {
  slide: { count: 12, bytes: 200 * 1024, label: '輪播圖片' },
  bg: { count: 3, bytes: 600 * 1024, label: '背景圖' },
} as const;
export type BoardImageKind = keyof typeof BOARD_IMAGE_LIMITS;
export const BOARD_BLOCKS_MAX = 20;
export const BLOCK_WIDGETS_MAX = 6;
export const TICKER_MAX = 200;
export const NOTICE_TITLE_MAX = 30;
export const NOTICE_TEXT_MAX = 200;
export const SHORT_TEXT_MAX = 30;
export const QR_URL_MAX = 500;

export const newWidget = (type: BoardWidgetType): BoardWidget => {
  switch (type) {
    case 'title': return { type, align: 'left' };
    case 'ticker': return { type, text: '' };
    case 'images': return { type, ids: [], seconds: 8 };
    case 'notice': return { type, title: '', text: '' };
    case 'countdown': return { type, label: '', at: 0, done: '時間到！' };
    case 'qr': return { type, url: '', caption: '' };
    default: return { type };
  }
};

type R<T> = { ok: true; value: T } | { ok: false; message: string };
const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length <= max;
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function parseWidget(v: unknown): R<BoardWidget> {
  if (!v || typeof v !== 'object') return fail('元件格式不對');
  const w = v as Record<string, unknown>;
  switch (w.type) {
    case 'title':
      return { ok: true, value: { type: 'title', align: w.align === 'center' ? 'center' : 'left' } };
    case 'count': case 'bunting': case 'hero': case 'list': case 'stats': case 'clock':
      return { ok: true, value: { type: w.type } };
    case 'ticker': {
      if (!str(w.text, TICKER_MAX)) return fail(`跑馬燈最多 ${TICKER_MAX} 個字`);
      if (!w.text.trim()) return fail('跑馬燈請填文字');
      return { ok: true, value: { type: 'ticker', text: w.text.trim() } };
    }
    case 'images': {
      // 允許沒有圖片：圖庫裡的圖片被刪光時不會讓整份設定存不了，看板上會跳過這個元件
      if (!Array.isArray(w.ids) || w.ids.length > BOARD_IMAGE_LIMITS.slide.count || !w.ids.every(x => typeof x === 'string' && BOARD_IMAGE_ID.test(x))) return fail('圖片輪播格式不對');
      if (!int(w.seconds, 3, 60)) return fail('圖片輪播每張停留秒數要在 3～60 秒之間');
      return { ok: true, value: { type: 'images', ids: [...new Set(w.ids as string[])], seconds: w.seconds } };
    }
    case 'notice': {
      if (!str(w.title, NOTICE_TITLE_MAX)) return fail(`公告標題最多 ${NOTICE_TITLE_MAX} 個字`);
      if (!str(w.text, NOTICE_TEXT_MAX)) return fail(`公告內容最多 ${NOTICE_TEXT_MAX} 個字`);
      if (!w.title.trim() && !w.text.trim()) return fail('文字公告請填標題或內容');
      return { ok: true, value: { type: 'notice', title: w.title.trim(), text: w.text.trim() } };
    }
    case 'countdown': {
      if (!str(w.label, SHORT_TEXT_MAX)) return fail(`倒數說明最多 ${SHORT_TEXT_MAX} 個字`);
      if (!str(w.done, SHORT_TEXT_MAX)) return fail(`倒數結束文字最多 ${SHORT_TEXT_MAX} 個字`);
      if (!int(w.at, 1, 8.64e15)) return fail('倒數計時請設定目標時間');
      return { ok: true, value: { type: 'countdown', label: w.label.trim(), at: w.at, done: w.done.trim() } };
    }
    case 'qr': {
      if (typeof w.url !== 'string' || !/^https?:\/\/\S+$/.test(w.url.trim()) || w.url.trim().length > QR_URL_MAX) return fail('QR Code 請填 http:// 或 https:// 開頭的網址');
      if (!str(w.caption, SHORT_TEXT_MAX)) return fail(`QR Code 說明最多 ${SHORT_TEXT_MAX} 個字`);
      return { ok: true, value: { type: 'qr', url: w.url.trim(), caption: w.caption.trim() } };
    }
    default:
      return fail('有不認得的元件');
  }
}

/** 檢查每一塊的位置與元件。失敗時 block 是有問題的那一塊的順序，編輯畫面用來跳過去 */
export function parseBlocks(v: unknown): { ok: true; value: BoardBlock[] } | { ok: false; message: string; block?: number } {
  if (!Array.isArray(v)) return fail('看板版面格式不對');
  if (v.length > BOARD_BLOCKS_MAX) return fail(`看板最多放 ${BOARD_BLOCKS_MAX} 塊`);
  const blocks: BoardBlock[] = [];
  for (const [i, b] of (v as unknown[]).entries()) {
    const bad = (message: string) => ({ ok: false as const, message, block: i });
    if (!b || typeof b !== 'object') return bad('看板版面格式不對');
    const { x, y, w, h, widgets, seconds } = b as Record<string, unknown>;
    if (!int(x, 0, GRID_COLS - 1) || !int(y, 0, GRID_ROWS - 1) || !int(w, 1, GRID_COLS - x) || !int(h, 1, GRID_ROWS - y)) return bad('有一塊超出畫面');
    if (blocks.some(o => overlaps(o, { x, y, w, h }))) return bad('有兩塊重疊了');
    if (!Array.isArray(widgets) || widgets.length === 0) return bad('每一塊至少要放一個元件');
    if (widgets.length > BLOCK_WIDGETS_MAX) return bad(`一塊最多放 ${BLOCK_WIDGETS_MAX} 個元件`);
    if (!int(seconds, 5, 300)) return bad('輪流顯示的秒數要在 5～300 秒之間');
    const list: BoardWidget[] = [];
    for (const item of widgets) {
      const r = parseWidget(item);
      if (!r.ok) return bad(r.message);
      list.push(r.value);
    }
    blocks.push({ x, y, w, h, widgets: list, seconds });
  }
  // 固定由上到下、由左到右；手機直向排列時照這個順序
  return { ok: true, value: blocks.sort((a, b) => a.y - b.y || a.x - b.x) };
}

export const overlaps = (a: GridRect, b: GridRect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (r: GridRect) => r.x >= 0 && r.y >= 0 && r.x + r.w <= GRID_COLS && r.y + r.h <= GRID_ROWS;
/** r 在畫面內，而且沒壓到 skip 以外的任何一塊 */
const fits = (blocks: BoardBlock[], r: GridRect, skip = -1) => inside(r) && !blocks.some((b, k) => k !== skip && overlaps(b, r));
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** 一塊裡放多個元件時，最小尺寸取最大的那個 */
export const minSize = (widgets: BoardWidget[]): [number, number] => [
  Math.max(...widgets.map(w => WIDGET_SIZES[w.type].min[0])),
  Math.max(...widgets.map(w => WIDGET_SIZES[w.type].min[1])),
];
export const tooSmall = (b: BoardBlock) => { const [w, h] = minSize(b.widgets); return b.w < w || b.h < h; };

export interface MoveResult {
  /** 移動後會落在哪裡，放不下時也有（畫紅框用） */
  rect: GridRect;
  /** null 表示放不下 */
  blocks: BoardBlock[] | null;
}

/** 把第 i 塊移到 (x, y)。壓到別塊時，如果指標（over）正好在那一塊上就兩塊互換位置 */
export function moveBlock(blocks: BoardBlock[], i: number, x: number, y: number, over?: { x: number; y: number }): MoveResult {
  const b = blocks[i]!;
  const rect = { x: clamp(x, 0, GRID_COLS - b.w), y: clamp(y, 0, GRID_ROWS - b.h), w: b.w, h: b.h };
  if (fits(blocks, rect, i)) return { rect, blocks: blocks.map((o, k) => (k === i ? { ...o, ...rect } : o)) };
  const j = over ? blocks.findIndex((o, k) => k !== i && overlaps(o, { ...over, w: 1, h: 1 })) : -1;
  if (j < 0) return { rect, blocks: null };
  const other = blocks[j]!;
  const at = ({ x, y, w, h }: GridRect) => ({ x, y, w, h });
  const mine = { ...b, ...at(other) };
  const theirs = { ...other, ...at(b) };
  if (tooSmall(mine) || tooSmall(theirs)) return { rect: at(other), blocks: null };
  return { rect: at(other), blocks: blocks.map((o, k) => (k === i ? mine : k === j ? theirs : o)) };
}

export type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** 拉第 i 塊的邊或角。碰到別塊、畫面邊緣或最小尺寸就停在那裡 */
export function resizeBlock(blocks: BoardBlock[], i: number, dir: ResizeDir, dx: number, dy: number): BoardBlock[] {
  const b = blocks[i]!;
  const [mw, mh] = minSize(b.widgets);
  // 本來就比最小尺寸小的（舊看板轉過來）只能放大，不會一拉就跳成最小尺寸
  const minW = Math.min(mw, b.w);
  const minH = Math.min(mh, b.h);
  const at = (ax: number, ay: number): GridRect => {
    const left = dir.includes('w') ? clamp(b.x + ax, 0, b.x + b.w - minW) : b.x;
    const right = dir.includes('e') ? clamp(b.x + b.w + ax, b.x + minW, GRID_COLS) : b.x + b.w;
    const top = dir.includes('n') ? clamp(b.y + ay, 0, b.y + b.h - minH) : b.y;
    const bottom = dir.includes('s') ? clamp(b.y + b.h + ay, b.y + minH, GRID_ROWS) : b.y + b.h;
    return { x: left, y: top, w: right - left, h: bottom - top };
  };
  // 由大到小試，取第一個放得下的
  let best: GridRect = b;
  let score = -1;
  for (let ax = 0; ax <= Math.abs(dx); ax++) {
    for (let ay = 0; ay <= Math.abs(dy); ay++) {
      if (ax + ay <= score) continue;
      const r = at(ax * Math.sign(dx), ay * Math.sign(dy));
      if (fits(blocks, r, i)) { best = r; score = ax + ay; }
    }
  }
  return blocks.map((o, k) => (k === i ? { ...o, x: best.x, y: best.y, w: best.w, h: best.h } : o));
}

/** 加入元件時依序試的大小：從預設尺寸一路縮到最小尺寸 */
const sizesOf = (type: BoardWidgetType): [number, number][] => {
  const { min, size } = WIDGET_SIZES[type];
  return [1, 0.75, 0.5, 0.25, 0].map(t => [Math.round(min[0] + (size[0] - min[0]) * t), Math.round(min[1] + (size[1] - min[1]) * t)]);
};
const newBlock = (type: BoardWidgetType, rect: GridRect): BoardBlock => ({ ...rect, widgets: [newWidget(type)], seconds: 15 });

/** 把新元件拖到畫面上，(x, y) 是滑鼠所在的格子，也是元件的中心；那裡空間不夠大就縮小一點 */
export function placeWidget(blocks: BoardBlock[], type: BoardWidgetType, x: number, y: number): MoveResult {
  const rects = sizesOf(type).map(([w, h]) => ({ x: clamp(x - Math.floor(w / 2), 0, GRID_COLS - w), y: clamp(y - Math.floor(h / 2), 0, GRID_ROWS - h), w, h }));
  const rect = rects.find(r => fits(blocks, r));
  return rect ? { rect, blocks: [...blocks, newBlock(type, rect)] } : { rect: rects.at(-1)!, blocks: null };
}

/** 幫新元件找第一個放得下的空位（跑馬燈從最下面找起），放不下就縮小；全滿時回傳 null */
export function autoPlace(blocks: BoardBlock[], type: BoardWidgetType): BoardBlock[] | null {
  for (const [w, h] of sizesOf(type)) {
    for (let n = 0; n + h <= GRID_ROWS; n++) {
      const y = type === 'ticker' ? GRID_ROWS - h - n : n;
      for (let x = 0; x + w <= GRID_COLS; x++) {
        if (fits(blocks, { x, y, w, h })) return [...blocks, newBlock(type, { x, y, w, h })];
      }
    }
  }
  return null;
}

/** 範本：標題列與跑馬燈中間的 H 列怎麼切，每格是 [x, y, w, h] */
type Cut = (H: number) => [number, number, number, number][];
const up = (H: number) => Math.ceil(H / 2);
export const BOARD_TEMPLATES: Record<string, { label: string; cut: Cut }> = {
  split23: { label: '左右 2:3', cut: H => [[0, 0, 10, H], [10, 0, 14, H]] },
  split11: { label: '左右 1:1', cut: H => [[0, 0, 12, H], [12, 0, 12, H]] },
  single: { label: '整個畫面', cut: H => [[0, 0, 24, H]] },
  topBottom: { label: '上大下小', cut: H => [[0, 0, 24, H - Math.round(H / 4)], [0, H - Math.round(H / 4), 24, Math.round(H / 4)]] },
  mainSide: { label: '左大，右邊上下', cut: H => [[0, 0, 14, H], [14, 0, 10, up(H)], [14, up(H), 10, H - up(H)]] },
  three: { label: '三欄', cut: H => [[0, 0, 8, H], [8, 0, 8, H], [16, 0, 8, H]] },
  four: { label: '四格', cut: H => [[0, 0, 12, up(H)], [12, 0, 12, up(H)], [0, up(H), 12, H - up(H)], [12, up(H), 12, H - up(H)]] },
  right: { label: '左邊留白', cut: H => [[14, 0, 10, H]] },
};
const FILLERS: BoardWidgetType[] = ['hero', 'list', 'stats', 'clock'];
/** 範本上下固定的位置放這些，其他元件依序放進範本的格子 */
const FRAME: BoardWidgetType[] = ['bunting', 'title', 'count', 'ticker'];

type Part = Pick<BoardBlock, 'widgets' | 'seconds'>;
const part = (w: BoardWidget): Part => ({ widgets: [w], seconds: 15 });

/** 照範本排：彩旗在最上面，再來是標題與已抽出幾項，跑馬燈在最下面，中間依序放 body */
function compose(id: string, frame: Partial<Record<BoardWidgetType, Part>>, body: Part[]): BoardBlock[] {
  const blocks: BoardBlock[] = [];
  const { bunting, title, count, ticker } = frame;
  let top = 0;
  if (bunting) { blocks.push({ x: 0, y: 0, w: 24, h: 1, ...bunting }); top = 1; }
  if (title) blocks.push({ x: 0, y: top, w: count ? 18 : 24, h: 2, ...title });
  if (count) blocks.push({ x: 18, y: top, w: 6, h: 2, ...count });
  if (title || count) top += 2;
  BOARD_TEMPLATES[id]!.cut(GRID_ROWS - top - (ticker ? 1 : 0)).forEach(([x, y, w, h], i) => {
    if (body[i]) blocks.push({ x, y: top + y, w, h, ...body[i] });
  });
  if (ticker) blocks.push({ x: 0, y: GRID_ROWS - 1, w: 24, h: 1, ...ticker });
  return blocks;
}

/** 沒調整過的看板 */
export const defaultBlocks = (bunting: boolean): BoardBlock[] =>
  compose('split23', { ...(bunting ? { bunting: part({ type: 'bunting' }) } : {}), title: part(newWidget('title')), count: part(newWidget('count')) }, [part({ type: 'hero' }), part({ type: 'list' })]);

/** 套用範本：原本的元件依序放進新位置，不夠的補上常用元件；dropped 是放不下被拿掉的幾塊 */
export function applyTemplate(blocks: BoardBlock[], id: string): { blocks: BoardBlock[]; dropped: number } {
  const frame: Partial<Record<BoardWidgetType, Part>> = {};
  const body: Part[] = [];
  for (const { widgets, seconds } of [...blocks].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const type = widgets[0]!.type;
    if (widgets.length === 1 && FRAME.includes(type) && !frame[type]) frame[type] = { widgets, seconds };
    else body.push({ widgets, seconds });
  }
  const slots = BOARD_TEMPLATES[id]!.cut(12).length;
  const used = new Set(body.flatMap(b => b.widgets.map(w => w.type)));
  const extra = FILLERS.filter(t => !used.has(t)).map(t => part(newWidget(t)));
  return { blocks: compose(id, frame, [...body, ...extra].slice(0, slots)), dropped: Math.max(0, body.length - slots) };
}

/** 舊格式換成格子：#31 的 both／list／hero，以及後來的 6 種版型加上彩旗、跑馬燈開關 */
export function upgradeLayout(t: Record<string, unknown>): Record<string, unknown> {
  if (t.v !== undefined) return t;
  const { layout, zones, bunting, ticker = '', reveal = 'none', ...rest } = t;
  const hero = { widgets: [{ type: 'hero' }], seconds: 15 };
  const list = { widgets: [{ type: 'list' }], seconds: 15 };
  const [id, body] = layout === 'both' ? ['split23', [hero, list]] : layout === 'hero' ? ['single', [hero]] : layout === 'list' ? ['single', [list]] : [layout, zones];
  if (typeof id !== 'string' || !Object.hasOwn(BOARD_TEMPLATES, id) || !Array.isArray(body) || typeof ticker !== 'string') return t;
  const blocks = compose(id, {
    ...(bunting === true ? { bunting: part({ type: 'bunting' }) } : {}),
    title: part(newWidget('title')),
    count: part({ type: 'count' }),
    ...(ticker.trim() ? { ticker: part({ type: 'ticker', text: ticker }) } : {}),
  }, body as Part[]);
  return { ...rest, v: 2, blocks, reveal };
}
