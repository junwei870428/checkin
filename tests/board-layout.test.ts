import { describe, expect, it } from 'vitest';
import { DEFAULT_BOARD_THEME, parseBoardTheme as parse } from '../src/shared/board';
import {
  applyTemplate, autoPlace, BOARD_TEMPLATES, defaultBlocks, moveBlock, newWidget, overlaps, parseBlocks, placeWidget, resizeBlock, upgradeLayout,
  type BoardBlock, type BoardWidgetType, type GridRect,
} from '../src/shared/board-layout';

/** 每次檢查的輸入與結果，最後存成檔案給單機版的 Rust 測試比對 */
const cases: unknown[] = [];
const parseBoardTheme: typeof parse = v => {
  const r = parse(v);
  cases.push({ input: v, result: r.ok ? { theme: r.theme } : { message: r.message } });
  return r;
};

const block = (type: BoardWidgetType, x: number, y: number, w: number, h: number): BoardBlock => ({ x, y, w, h, widgets: [newWidget(type)], seconds: 15 });
const at = ({ x, y, w, h }: GridRect) => [x, y, w, h];
const pos = (blocks: BoardBlock[]) => Object.fromEntries(blocks.map(b => [b.widgets[0]!.type, at(b)]));
const apart = (blocks: BoardBlock[]) => blocks.every((a, i) => blocks.every((b, j) => i === j || !overlaps(a, b)));

describe('拖動一塊', () => {
  const blocks = [block('hero', 0, 0, 10, 10), block('list', 12, 0, 12, 10), block('clock', 0, 12, 8, 5)];

  it('空位可以放，超出畫面時貼齊邊緣', () => {
    expect(at(moveBlock(blocks, 2, 9, 11).blocks![2]!)).toEqual([9, 11, 8, 5]);
    expect(at(moveBlock(blocks, 2, 99, 99).blocks![2]!)).toEqual([16, 13, 8, 5]);
    expect(at(moveBlock(blocks, 2, -5, 12).blocks![2]!)).toEqual([0, 12, 8, 5]);
  });

  it('壓到別塊就放不下，還是告訴畫面會落在哪裡', () => {
    expect(moveBlock(blocks, 2, 4, 6)).toEqual({ rect: { x: 4, y: 6, w: 8, h: 5 }, blocks: null });
  });

  it('滑鼠拖到另一塊上面時兩塊互換位置與大小；換過去會太小就不換', () => {
    const r = moveBlock(blocks, 0, 8, 0, { x: 13, y: 4 });
    expect(pos(r.blocks!)).toEqual({ hero: [12, 0, 12, 10], list: [0, 0, 10, 10], clock: [0, 12, 8, 5] });
    expect(moveBlock(blocks, 0, 0, 8, { x: 2, y: 13 }).blocks).toBeNull();
  });
});

describe('調整大小', () => {
  const blocks = [block('list', 0, 0, 10, 8), block('clock', 14, 0, 6, 5)];

  it('一次一格，碰到別塊與畫面邊緣就停', () => {
    expect(at(resizeBlock(blocks, 0, 'e', 2, 0)[0]!)).toEqual([0, 0, 12, 8]);
    expect(at(resizeBlock(blocks, 0, 'e', 9, 0)[0]!)).toEqual([0, 0, 14, 8]);
    expect(at(resizeBlock(blocks, 0, 's', 0, 99)[0]!)).toEqual([0, 0, 10, 18]);
    expect(at(resizeBlock(blocks, 1, 'nw', -99, -99)[1]!)).toEqual([10, 0, 10, 5]);
  });

  it('不能小於元件的最小尺寸；本來就太小的只能放大', () => {
    expect(at(resizeBlock(blocks, 0, 'w', 99, 0)[0]!)).toEqual([4, 0, 6, 8]);
    const small = [block('hero', 0, 0, 3, 3)];
    expect(at(resizeBlock(small, 0, 'se', -2, -2)[0]!)).toEqual([0, 0, 3, 3]);
    expect(at(resizeBlock(small, 0, 'se', 1, 1)[0]!)).toEqual([0, 0, 4, 4]);
  });
});

describe('加入元件', () => {
  it('拖到指定位置，以滑鼠為中心；空間不夠大就縮小，壓到別塊就不能放', () => {
    expect(at(placeWidget([], 'clock', 12, 9).blocks![0]!)).toEqual([8, 7, 8, 5]);
    expect(at(placeWidget([], 'clock', 23, 0).blocks![0]!)).toEqual([16, 0, 8, 5]);
    expect(at(placeWidget([block('list', 0, 0, 24, 14)], 'clock', 12, 16).blocks![1]!)).toEqual([9, 14, 6, 4]);
    expect(placeWidget([block('list', 0, 0, 24, 10)], 'clock', 4, 6).blocks).toBeNull();
  });

  it('用點的會自動找空位，空位不夠大就縮小，全滿時放不下', () => {
    expect(at(autoPlace([block('list', 0, 0, 24, 6)], 'clock')![1]!)).toEqual([0, 6, 8, 5]);
    expect(at(autoPlace([block('list', 0, 0, 24, 14)], 'clock')![1]!)).toEqual([0, 14, 6, 4]);
    expect(at(autoPlace([block('list', 0, 0, 24, 14)], 'ticker')![1]!)).toEqual([0, 17, 24, 1]);
    expect(autoPlace([block('list', 0, 0, 24, 16)], 'clock')).toBeNull();
  });
});

describe('範本', () => {
  it('每個範本都不重疊、不超出畫面，存得進去', () => {
    for (const id of Object.keys(BOARD_TEMPLATES)) {
      for (const start of [defaultBlocks(true), defaultBlocks(false), []]) {
        const { blocks } = applyTemplate(start, id);
        expect(parseBlocks(blocks).ok, id).toBe(true);
      }
    }
  });

  it('彩旗、標題留在上面、跑馬燈留在下面，其他元件依序搬進去；放不下的回報幾塊', () => {
    const mine = [...defaultBlocks(true).map(b => (b.widgets[0]!.type === 'list' ? { ...b, h: 14 } : b)), { ...block('ticker', 0, 17, 24, 1) }];
    const four = applyTemplate(mine, 'four');
    expect(pos(four.blocks)).toEqual({
      bunting: [0, 0, 24, 1], title: [0, 1, 18, 2], count: [18, 1, 6, 2], ticker: [0, 17, 24, 1],
      hero: [0, 3, 12, 7], list: [12, 3, 12, 7], stats: [0, 10, 12, 7], clock: [12, 10, 12, 7],
    });
    expect(four.dropped).toBe(0);
    const right = applyTemplate(four.blocks, 'right');
    expect(right.dropped).toBe(3);
    expect(right.blocks.map(b => b.widgets[0]!.type).sort()).toEqual(['bunting', 'count', 'hero', 'ticker', 'title']);
  });
});

describe('舊看板自動換成格子', () => {
  const { v, blocks, ...rest } = DEFAULT_BOARD_THEME;
  const zone = (...types: BoardWidgetType[]) => ({ widgets: types.map(newWidget), seconds: 20 });
  const upgrade = (old: Record<string, unknown>) => {
    const r = parseBoardTheme({ ...rest, title: '尾牙', bunting: true, ticker: '', ...old });
    if (!r.ok) throw new Error(r.message);
    expect(r.theme.title).toBe('尾牙');
    expect(apart(r.theme.blocks)).toBe(true);
    return r.theme;
  };
  const FRAME = { bunting: [0, 0, 24, 1], title: [0, 1, 18, 2], count: [18, 1, 6, 2] };

  it.each([
    ['split23', ['hero', 'list'], { hero: [0, 3, 10, 15], list: [10, 3, 14, 15] }],
    ['split11', ['hero', 'list'], { hero: [0, 3, 12, 15], list: [12, 3, 12, 15] }],
    ['single', ['list'], { list: [0, 3, 24, 15] }],
    ['topBottom', ['list', 'stats'], { list: [0, 3, 24, 11], stats: [0, 14, 24, 4] }],
    ['mainSide', ['list', 'hero', 'clock'], { list: [0, 3, 14, 15], hero: [14, 3, 10, 8], clock: [14, 11, 10, 7] }],
    ['three', ['hero', 'list', 'stats'], { hero: [0, 3, 8, 15], list: [8, 3, 8, 15], stats: [16, 3, 8, 15] }],
  ] as const)('%s 版型', (layout, types, expected) => {
    expect(pos(upgrade({ layout, zones: types.map(t => zone(t)) }).blocks)).toEqual({ ...FRAME, ...expected });
  });

  it('輪流顯示的元件與秒數照搬；沒有彩旗就往上移，有跑馬燈就留最下面一列', () => {
    const t = upgrade({ layout: 'single', zones: [zone('hero', 'stats')], bunting: false, ticker: '感謝贊助' });
    expect(t.blocks).toEqual([
      { ...block('title', 0, 0, 18, 2) },
      { ...block('count', 18, 0, 6, 2) },
      { x: 0, y: 2, w: 24, h: 15, ...zone('hero', 'stats') },
      { x: 0, y: 17, w: 24, h: 1, widgets: [{ type: 'ticker', text: '感謝贊助' }], seconds: 15 },
    ]);
  });

  it('更早的 both／list／hero 格式', () => {
    const old = (layout: string) => upgrade({ layout, zones: undefined, ticker: undefined, reveal: undefined });
    expect(old('both')).toEqual({ ...DEFAULT_BOARD_THEME, title: '尾牙' });
    expect(pos(old('list').blocks)).toEqual({ ...FRAME, list: [0, 3, 24, 15] });
    expect(pos(old('hero').blocks)).toEqual({ ...FRAME, hero: [0, 3, 24, 15] });
  });

  it('已經是格子的不動；看不懂的不硬轉，交給檢查擋下', () => {
    const now = { ...DEFAULT_BOARD_THEME };
    expect(upgradeLayout(now)).toBe(now);
    expect(parseBoardTheme({ ...rest, layout: 'grid', zones: [] }).ok).toBe(false);
    expect(parseBoardTheme({ ...DEFAULT_BOARD_THEME, v: 3 }).ok).toBe(false);
  });
});

describe('單機版', () => {
  const widgets = (...list: unknown[]) => ({ ...DEFAULT_BOARD_THEME, blocks: [{ x: 0, y: 0, w: 24, h: 18, widgets: list, seconds: 15 }] });
  const id = 'A'.repeat(16);

  it('每種元件與每種錯誤都有案例；案例檔是最新的（規則或案例有改時用 npx vitest run tests/board-layout.test.ts -u 更新）', async () => {
    const good = [
      { type: 'title', align: 'center' }, { type: 'ticker', text: ' 恭喜 ' }, { type: 'images', ids: [id, id], seconds: 3 }, { type: 'notice', title: '', text: '領獎時間' },
      { type: 'countdown', label: '', at: 1, done: '' }, { type: 'qr', url: 'https://example.com/a', caption: '' },
    ];
    expect(parseBoardTheme(widgets(...good)).ok).toBe(true);
    const bad = [
      null, { type: 'video' }, { type: 'ticker', text: ' ' }, { type: 'ticker', text: '字'.repeat(201) }, { type: 'images', ids: ['x'], seconds: 3 }, { type: 'images', ids: [], seconds: 2 },
      { type: 'notice', title: ' ', text: '' }, { type: 'notice', title: '字'.repeat(31), text: '' }, { type: 'notice', title: '', text: '字'.repeat(201) },
      { type: 'countdown', label: '', at: 0, done: '' }, { type: 'countdown', label: 1, at: 1, done: '' }, { type: 'countdown', label: '', at: 1, done: '字'.repeat(31) },
      { type: 'qr', url: 'ftp://a', caption: '' }, { type: 'qr', url: 'https://a b', caption: '' }, { type: 'qr', url: 'https://a', caption: '字'.repeat(31) },
    ];
    for (const w of bad) expect(parseBoardTheme(widgets(w)).ok, JSON.stringify(w)).toBe(false);
    const t = DEFAULT_BOARD_THEME;
    const [first] = t.blocks;
    const wrong: unknown[] = [
      null, 'x', { ...t, preset: 'x' }, { ...t, title: '字'.repeat(41) }, { ...t, subtitle: 1 }, { ...t, bg: 'red' }, { ...t, showDept: 1 }, { ...t, showPending: 'x' }, { ...t, blocks: {} },
      { ...t, blocks: Array(21).fill(first) }, { ...t, blocks: [first, first] }, { ...t, blocks: [null] }, { ...t, blocks: [{ ...first, w: 25 }] }, { ...t, blocks: [{ ...first, widgets: [] }] },
      { ...t, blocks: [{ ...first, widgets: Array(7).fill({ type: 'hero' }) }] }, { ...t, blocks: [{ ...first, seconds: 4 }] }, { ...t, background: { image: id, fit: 'cover', dim: 81 } },
      { ...t, background: { image: 'x', fit: 'cover', dim: 0 } }, { ...t, reveal: 'x' }, { ...t, scale: 'x' }, { ...t, logo: 'https://x' }, { ...t, logo: `data:image/png;base64,${'A'.repeat(280_000)}` },
    ];
    for (const v of wrong) expect(parseBoardTheme(v).ok, JSON.stringify(v)?.slice(0, 80)).toBe(false);
    const right = [
      { ...t, title: ' 尾牙 ', bg: '#abcdef', background: { image: id, fit: 'contain', dim: 80 }, logo: 'data:image/svg+xml;base64,AA==' },
      { ...t, showPending: undefined }, { ...t, showPending: false, blocks: [...t.blocks].reverse() }, { ...t, blocks: [] },
    ];
    for (const v of right) expect(parseBoardTheme(v).ok).toBe(true);
    // 太大的 Logo 只留在線上版檢查，案例檔不放 280KB 的內容
    const small = cases.map(c => JSON.stringify(c)).filter(c => c.length < 10_000);
    await expect(`[\n${small.join(',\n')}\n]\n`).toMatchFileSnapshot('../desktop/tests/board-theme.json');
  });
});
