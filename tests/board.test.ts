import { describe, expect, it } from 'vitest';
import { DEFAULT_BOARD_THEME, presetTheme, type BoardData, type BoardLink, type BoardTheme } from '../src/shared/board';
import type { GridRect } from '../src/shared/board-layout';
import type { EventDetail } from '../src/shared/event';
import type { Bindings } from '../src/worker/env';
import { call, makeEnv, seedEmployees, seedEvent, seedStaff, seedUser } from './helpers/d1';

const WANG = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };
const LEE = { empNo: '002001', name: '李小華', dept: '業務部', plant: '台中廠' };

async function setup(o: { startAt?: number; rehearsal?: boolean } = {}) {
  const env = makeEnv();
  const owner = await seedUser(env, { username: 'amy', name: '林承辦' });
  const ev = await seedEvent(env, { ownerId: owner.id, name: '尾牙', code: 'XMAS', ...o, stations: [{ name: '入場報到', kind: 'checkin' }, { name: '扭蛋', kind: 'gift' }] });
  await seedEmployees(env, [WANG, LEE]);
  const staff = await seedStaff(env, { eventId: ev.id, account: 'XMAS-01' });
  const [, gift] = ev.stationIds as [string, string];
  const d = (await call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: owner.cookie })).json;
  await call(env, 'PUT', `/api/events/${ev.id}`, {
    cookie: owner.cookie,
    body: {
      name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
      stations: [
        ...d.stations.map(s => ({ id: s.id, name: s.name, requireCheckin: false, ...(s.id === gift ? { giftMode: 'draw' } : {}) })),
        { name: '紀念品', requireCheckin: false, giftMode: 'souvenir' },
      ],
    },
  });
  await call(env, 'PUT', `/api/events/${ev.id}/stations/${gift}/prizes`, {
    cookie: owner.cookie, body: { prizes: [{ no: 1, name: '頭獎 iPad', winner: null }, { no: 2, name: '二獎 氣炸鍋', winner: null }] },
  });
  const scan = (code: string, prizeNo: number) => call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: gift, code, prizeNo } });
  const link = async () => (await call<BoardLink>(env, 'POST', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json.token!;
  const board = (token: string, etag?: string | null) =>
    call<BoardData>(env, 'GET', `/api/board/${token}`, etag ? { headers: { 'If-None-Match': etag } } : {});
  return { env, owner, ev, gift, staff, scan, link, board };
}

describe('得獎看板', () => {
  it('不用登入就能用連結看到獎項與得獎人的姓名、部門，不含工號；只列獎項關卡', async () => {
    const { scan, link, board, gift } = await setup();
    await scan(WANG.empNo, 2);
    const res = await board(await link());
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      event: { name: '尾牙' },
      rehearsal: false,
      stations: [{
        id: gift, name: '扭蛋', draw: true,
        prizes: [
          { no: 1, name: '頭獎 iPad', winnerName: null, winnerDept: null, at: null },
          { no: 2, name: '二獎 氣炸鍋', winnerName: WANG.name, winnerDept: WANG.dept, at: expect.any(Number) },
        ],
      }],
      theme: DEFAULT_BOARD_THEME,
    });
    expect(JSON.stringify(res.json)).not.toContain(WANG.empNo);
  });

  it('關閉「顯示得獎人部門」時，公開的看板資料完全不含部門', async () => {
    const { env, ev, owner, scan, link, board } = await setup();
    await scan(WANG.empNo, 2);
    const token = await link();
    await call(env, 'PUT', `/api/events/${ev.id}/board/theme`, { cookie: owner.cookie, body: { ...DEFAULT_BOARD_THEME, showDept: false } });
    const res = await board(token);
    expect(res.json.stations[0].prizes[1]).toEqual({ no: 2, name: '二獎 氣炸鍋', winnerName: WANG.name, winnerDept: null, at: expect.any(Number) });
    expect(JSON.stringify(res.json)).not.toContain(WANG.dept);
  });

  it('撤銷的紀錄不顯示；演練期間只顯示演練紀錄並標示演練', async () => {
    const { env, ev, gift, scan, link, board } = await setup({ startAt: Date.now() + 3600_000, rehearsal: true });
    await scan(LEE.empNo, 1);
    await env.DB.prepare(
      `INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, device, manual, prize_no, voided_at)
       VALUES ('v1', ?, ?, ?, 1, 1, 'x', '', 'mobile', 0, 2, 5)`,
    ).bind(ev.id, gift, WANG.empNo).run();
    const res = (await board(await link())).json;
    expect(res.rehearsal).toBe(true);
    expect(res.stations[0].prizes.map(p => p.winnerName)).toEqual([LEE.name, null]);
  });

  it('重新產生後舊連結失效；格式不對或不存在的連結回 404', async () => {
    const { link, board } = await setup();
    const old = await link();
    const next = await link();
    expect(next).not.toBe(old);
    expect(next).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await board(old)).status).toBe(404);
    expect((await board(next)).status).toBe(200);
    expect(((await board('x')).json as unknown as { error: { message: string } }).error.message).toBe('看板連結無效，請向活動承辦人索取新的連結');
  });

  it('承辦人可以查詢連結，別人的活動回 404，並記錄操作', async () => {
    const { env, ev, owner, link } = await setup();
    expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json).toEqual({ token: null, theme: DEFAULT_BOARD_THEME, draft: null, rev: 0, images: [], backgrounds: [] });
    const token = await link();
    expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json).toEqual({ token, theme: DEFAULT_BOARD_THEME, draft: null, rev: 0, images: [], backgrounds: [] });
    const other = await seedUser(env, { username: 'bob' });
    expect((await call(env, 'POST', `/api/events/${ev.id}/board`, { cookie: other.cookie })).status).toBe(404);
    expect((await call(env, 'GET', `/api/events/${ev.id}/board`)).status).toBe(401);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'board_link_reset'").first('n')).toBe(1);
  });

  it('資料沒變時回 304 不重查清單；領獎、撤銷、改獎項、清除演練紀錄後回 200 與新的 ETag', async () => {
    const { env, ev, gift, owner, staff, scan, link, board } = await setup();
    const token = await link();
    const first = await board(token);
    let etag = first.headers.get('ETag')!;
    expect(etag).toMatch(/^"\d+-\d+-[01]"$/);
    const notModified = await board(token, etag);
    expect(notModified.status).toBe(304);
    expect(notModified.json).toBeNull();
    expect((await board(token, `W/${etag}`)).status).toBe(304);

    const changed = async () => {
      const res = await board(token, etag);
      expect(res.status).toBe(200);
      expect(res.headers.get('ETag')).not.toBe(etag);
      etag = res.headers.get('ETag')!;
      expect((await board(token, etag)).status).toBe(304);
      return res.json;
    };

    const won = await scan(WANG.empNo, 2);
    expect((await changed()).stations[0].prizes[1].winnerName).toBe(WANG.name);

    // 非獎項關卡的刷卡不影響看板
    const [checkin] = ev.stationIds as [string];
    await call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: checkin, code: LEE.empNo } });
    expect((await board(token, etag)).status).toBe(304);

    await call(env, 'POST', '/api/checkin/void', { cookie: staff.cookie, body: { scanId: won.json.scan.id } });
    expect((await changed()).stations[0].prizes[1].winnerName).toBeNull();

    await call(env, 'PUT', `/api/events/${ev.id}/stations/${gift}/prizes`, {
      cookie: owner.cookie, body: { prizes: [{ no: 1, name: '頭獎 MacBook', winner: null }, { no: 2, name: '二獎 氣炸鍋', winner: null }] },
    });
    expect((await changed()).stations[0].prizes[0].name).toBe('頭獎 MacBook');

    await call(env, 'POST', `/api/events/${ev.id}/clear-rehearsal`, { cookie: owner.cookie });
    await changed();

    await call(env, 'PUT', `/api/events/${ev.id}/board/theme`, { cookie: owner.cookie, body: { ...DEFAULT_BOARD_THEME, title: '年終感恩' } });
    expect((await changed()).theme.title).toBe('年終感恩');
  });

  describe('事先指定得獎人的關卡', () => {
    async function presetSetup(o: Parameters<typeof setup>[0] = {}) {
      const s = await setup(o);
      const { env, ev, owner, gift, staff } = s;
      const detail = async () => (await call<EventDetail>(env, 'GET', `/api/events/${ev.id}`, { cookie: owner.cookie })).json;
      const d = await detail();
      await call(env, 'PUT', `/api/events/${ev.id}`, {
        cookie: owner.cookie,
        body: {
          name: d.name, startAt: d.startAt, endAt: d.endAt, scope: d.scope, version: d.version,
          stations: [...d.stations.map(x => ({ id: x.id, name: x.name, requireCheckin: x.requireCheckin })), { name: '摸彩', requireCheckin: false, giftMode: 'prize' }],
        },
      });
      const preset = (await detail()).stations.at(-1)!.id;
      const saveWinner = async (winner: string | null) => {
        const res = await call(env, 'PUT', `/api/events/${ev.id}/stations/${preset}/prizes`, { cookie: owner.cookie, body: { prizes: [{ no: 1, name: '頭獎 電視', winner }] } });
        expect(res.status).toBe(200);
      };
      const claim = async (code: string) => {
        const res = await call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: preset, code } });
        expect(res.json.status).toBe('ok');
        return res.json.scan.id as string;
      };
      const token = await s.link();
      const stations = async () => (await s.board(token)).json.stations;
      const prize = async () => (await stations()).find(x => x.id === preset)!.prizes[0]!;
      const drawn = async () => (await stations()).find(x => x.id === gift)!.prizes;
      return { ...s, token, saveWinner, claim, prize, drawn };
    }

    it('存好得獎人就顯示姓名與部門，還沒有領獎時間；本人刷卡後才有領獎時間；不含工號', async () => {
      const { token, board, saveWinner, claim, prize } = await presetSetup();
      await saveWinner(null);
      const first = await board(token);
      expect(first.json.stations.map(x => [x.name, x.draw])).toEqual([['扭蛋', true], ['摸彩', false]]);
      expect(await prize()).toEqual({ no: 1, name: '頭獎 電視', winnerName: null, winnerDept: null, at: null });

      await saveWinner(WANG.empNo);
      const res = await board(token, first.headers.get('ETag'));
      expect(res.status).toBe(200);
      expect(await prize()).toEqual({ no: 1, name: '頭獎 電視', winnerName: WANG.name, winnerDept: WANG.dept, at: null });
      expect(JSON.stringify(res.json)).not.toContain(WANG.empNo);

      await claim(WANG.empNo);
      expect(await prize()).toEqual({ no: 1, name: '頭獎 電視', winnerName: WANG.name, winnerDept: WANG.dept, at: expect.any(Number) });
    });

    it('換人後顯示新的人，清空後回到還沒抽出', async () => {
      const { saveWinner, prize } = await presetSetup();
      await saveWinner(WANG.empNo);
      await saveWinner(LEE.empNo);
      expect(await prize()).toMatchObject({ winnerName: LEE.name, winnerDept: LEE.dept, at: null });
      await saveWinner(null);
      expect(await prize()).toMatchObject({ winnerName: null, winnerDept: null, at: null });
    });

    it('撤銷領獎後回到待領獎，得獎人不變', async () => {
      const { env, staff, saveWinner, claim, prize } = await presetSetup();
      await saveWinner(WANG.empNo);
      const scanId = await claim(WANG.empNo);
      await call(env, 'POST', '/api/checkin/void', { cookie: staff.cookie, body: { scanId } });
      expect(await prize()).toMatchObject({ winnerName: WANG.name, at: null });
    });

    it('同一場的現場抽關卡不受影響：刷卡登記後才有得獎人', async () => {
      const { saveWinner, scan, drawn } = await presetSetup();
      await saveWinner(WANG.empNo);
      expect((await drawn()).map(p => p.winnerName)).toEqual([null, null]);
      await scan(LEE.empNo, 2);
      expect(await drawn()).toMatchObject([{ winnerName: null, at: null }, { winnerName: LEE.name, at: expect.any(Number) }]);
    });

    it('演練時也顯示得獎人，領獎狀態看演練紀錄；換人或清空後不沿用前一個人的演練紀錄；正式開始後回到待領獎', async () => {
      const { env, ev, owner, saveWinner, claim, prize } = await presetSetup({ startAt: Date.now() + 1800_000, rehearsal: true });
      await saveWinner(WANG.empNo);
      expect(await prize()).toMatchObject({ winnerName: WANG.name, at: null });
      await claim(WANG.empNo);
      expect(await prize()).toMatchObject({ winnerName: WANG.name, at: expect.any(Number) });

      await saveWinner(LEE.empNo);
      expect(await prize()).toMatchObject({ winnerName: LEE.name, at: null });
      await saveWinner(null);
      expect(await prize()).toMatchObject({ winnerName: null, at: null });

      await saveWinner(WANG.empNo);
      expect(await prize()).toMatchObject({ winnerName: WANG.name, at: expect.any(Number) });
      expect((await call(env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: owner.cookie })).status).toBe(200);
      expect(await prize()).toMatchObject({ winnerName: WANG.name, at: null });
    });

    it('關閉「顯示得獎人部門」時，待領獎的人也不送部門', async () => {
      const { env, ev, owner, token, board, saveWinner, prize } = await presetSetup();
      await saveWinner(WANG.empNo);
      await call(env, 'PUT', `/api/events/${ev.id}/board/theme`, { cookie: owner.cookie, body: { ...DEFAULT_BOARD_THEME, showDept: false } });
      expect(await prize()).toMatchObject({ winnerName: WANG.name, winnerDept: null });
      expect(JSON.stringify((await board(token)).json)).not.toContain(WANG.dept);
    });

    it('連結錯誤或已失效時回 404，不會帶出得獎人', async () => {
      const { token, link, board, saveWinner } = await presetSetup();
      await saveWinner(WANG.empNo);
      await link();
      for (const bad of [token, 'x'.repeat(32), 'x']) {
        const res = await board(bad);
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: { code: 'not_found', message: '看板連結無效，請向活動承辦人索取新的連結' } });
      }
    });
  });

  describe('看板外觀', () => {
    const LOGO = 'data:image/png;base64,iVBORw0KGgo=';
    const put = (env: ReturnType<typeof makeEnv>, id: string, cookie: string | undefined, body: unknown) =>
      call<BoardLink>(env, 'PUT', `/api/events/${id}/board/theme`, { cookie, body });
    const message = (r: { json: unknown }) => (r.json as { error: { message: string } }).error.message;
    const block = (widget: unknown, at: Partial<GridRect> = {}) => ({ x: 0, y: 0, w: 4, h: 4, ...at, widgets: [widget], seconds: 15 });

    it('承辦人可以存外觀設定，看板與連結查詢都帶出新設定，並記錄操作', async () => {
      const { env, ev, owner, link, board } = await setup();
      const at = Date.now() + 3600_000;
      const theme: BoardTheme = {
        ...presetTheme('redgold'), title: '  年終感恩餐會 ', subtitle: '謝謝大家', bg: '#abcdef', scale: 'large', showDept: false, logo: LOGO,
        reveal: 'roll',
        blocks: [
          { x: 0, y: 17, w: 24, h: 1, widgets: [{ type: 'ticker', text: ' 感謝贊助 ' }], seconds: 15 },
          { x: 0, y: 0, w: 24, h: 2, widgets: [{ type: 'title', align: 'center' }], seconds: 15 },
          { x: 14, y: 2, w: 10, h: 8, widgets: [{ type: 'list' }, { type: 'stats' }, { type: 'clock' }], seconds: 10 },
          { x: 0, y: 2, w: 14, h: 15, widgets: [{ type: 'hero' }, { type: 'notice', title: ' 頭獎 ', text: '20:30 開抽' }], seconds: 20 },
          { x: 14, y: 10, w: 10, h: 7, widgets: [{ type: 'countdown', label: '頭獎倒數', at, done: '開抽！' }, { type: 'qr', url: ' https://example.com/photos ', caption: '活動相簿' }], seconds: 15 },
        ],
      };
      const res = await put(env, ev.id, owner.cookie, theme);
      expect(res.status).toBe(200);
      const saved: BoardTheme = {
        ...theme, title: '年終感恩餐會', bg: '#ABCDEF',
        // 存檔後固定由上到下、由左到右
        blocks: [
          { x: 0, y: 0, w: 24, h: 2, widgets: [{ type: 'title', align: 'center' }], seconds: 15 },
          { x: 0, y: 2, w: 14, h: 15, widgets: [{ type: 'hero' }, { type: 'notice', title: '頭獎', text: '20:30 開抽' }], seconds: 20 },
          theme.blocks[2]!,
          { x: 14, y: 10, w: 10, h: 7, widgets: [{ type: 'countdown', label: '頭獎倒數', at, done: '開抽！' }, { type: 'qr', url: 'https://example.com/photos', caption: '活動相簿' }], seconds: 15 },
          { x: 0, y: 17, w: 24, h: 1, widgets: [{ type: 'ticker', text: '感謝贊助' }], seconds: 15 },
        ],
      };
      expect(res.json.theme).toEqual(saved);
      expect((await board(await link())).json.theme).toEqual(saved);
      expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json.theme).toEqual(saved);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'board_theme_update'").first('n')).toBe(1);
    });

    it('關閉「待領獎」標示會存起來；舊設定沒有這一欄時照樣標示', async () => {
      const { env, ev, owner, link, board } = await setup();
      const res = await put(env, ev.id, owner.cookie, { ...DEFAULT_BOARD_THEME, showPending: false });
      expect(res.json.theme.showPending).toBe(false);
      expect((await board(await link())).json.theme.showPending).toBe(false);
      const { showPending: _, ...old } = DEFAULT_BOARD_THEME;
      await env.DB.prepare('UPDATE events SET board_theme = ? WHERE id = ?').bind(JSON.stringify(old), ev.id).run();
      expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json.theme.showPending).toBe(true);
    });

    it('格式不對的設定回 400 並說明原因，不會存進去', async () => {
      const { env, ev, owner } = await setup();
      const bad: [Partial<Record<keyof BoardTheme, unknown>>, string][] = [
        [{ preset: 'neon' }, '請選擇主題'],
        [{ title: '字'.repeat(41) }, '看板標題最多 40 個字'],
        [{ subtitle: '字'.repeat(61) }, '副標題最多 60 個字'],
        [{ bg: 'red' }, '顏色格式不對'],
        [{ primary: '#12345' }, '顏色格式不對'],
        [{ blocks: null }, '看板版面格式不對'],
        [{ blocks: Array.from({ length: 21 }, (_, i) => block({ type: 'clock' }, { x: i, w: 1 })) }, '看板最多放 20 塊'],
        [{ blocks: [block({ type: 'clock' }, { x: 20, w: 5 })] }, '有一塊超出畫面'],
        [{ blocks: [block({ type: 'clock' }, { y: 17, h: 2 })] }, '有一塊超出畫面'],
        [{ blocks: [block({ type: 'clock' }, { x: 1.5 })] }, '有一塊超出畫面'],
        [{ blocks: [block({ type: 'clock' }, { w: 0 })] }, '有一塊超出畫面'],
        [{ blocks: [block({ type: 'clock' }), block({ type: 'hero' }, { x: 3, y: 3 })] }, '有兩塊重疊了'],
        [{ blocks: [{ ...block({ type: 'clock' }), widgets: [] }] }, '每一塊至少要放一個元件'],
        [{ blocks: [{ ...block({ type: 'clock' }), widgets: Array(7).fill({ type: 'hero' }) }] }, '一塊最多放 6 個元件'],
        [{ blocks: [{ ...block({ type: 'clock' }), seconds: 4 }] }, '輪流顯示的秒數要在 5～300 秒之間'],
        [{ blocks: [block({ type: 'video' })] }, '有不認得的元件'],
        [{ blocks: [block({ type: 'notice', title: ' ', text: '' })] }, '文字公告請填標題或內容'],
        [{ blocks: [block({ type: 'countdown', label: '', at: 0, done: '' })] }, '倒數計時請設定目標時間'],
        [{ blocks: [block({ type: 'qr', url: 'javascript:alert(1)', caption: '' })] }, 'QR Code 請填 http:// 或 https:// 開頭的網址'],
        [{ blocks: [block({ type: 'images', ids: ['../x'], seconds: 8 })] }, '圖片輪播格式不對'],
        [{ blocks: [block({ type: 'ticker', text: '字'.repeat(201) })] }, '跑馬燈最多 200 個字'],
        [{ blocks: [block({ type: 'ticker', text: ' ' })] }, '跑馬燈請填文字'],
        [{ v: 3 }, '看板外觀設定格式不對'],
        [{ reveal: 'boom' }, '請選擇得獎揭曉效果'],
        [{ scale: 'huge' }, '請選擇字體大小'],
        [{ showDept: 'yes' }, '看板外觀設定格式不對'],
        [{ showPending: 'yes' }, '看板外觀設定格式不對'],
        [{ logo: 'data:text/html;base64,PGgxPg==' }, 'Logo 只能是 PNG、JPG、WebP 或 SVG 圖片'],
        [{ logo: 'https://example.com/a.png' }, 'Logo 只能是 PNG、JPG、WebP 或 SVG 圖片'],
        [{ logo: `data:image/png;base64,${'A'.repeat(280_000)}` }, 'Logo 檔案太大，請小於 200KB'],
      ];
      for (const [patch, msg] of bad) {
        const res = await put(env, ev.id, owner.cookie, { ...DEFAULT_BOARD_THEME, ...patch });
        expect(res.status, JSON.stringify(patch).slice(0, 60)).toBe(400);
        expect(message(res)).toBe(msg);
      }
      expect(await env.DB.prepare('SELECT board_theme FROM events WHERE id = ?').bind(ev.id).first('board_theme')).toBeNull();
    });

    it('別人的活動回 404，沒登入回 401', async () => {
      const { env, ev } = await setup();
      const other = await seedUser(env, { username: 'bob' });
      expect((await put(env, ev.id, other.cookie, DEFAULT_BOARD_THEME)).status).toBe(404);
      expect((await put(env, ev.id, undefined, DEFAULT_BOARD_THEME)).status).toBe(401);
    });

    it('舊格式的設定讀出來就是格子，標題、顏色都保留；還開著的舊後台存檔也收得下', async () => {
      const { env, ev, owner, link, board } = await setup();
      const token = await link();
      const { v, blocks, ...rest } = { ...DEFAULT_BOARD_THEME, title: '尾牙', bg: '#123456' };
      const old = { ...rest, bunting: true, layout: 'split23', zones: [{ widgets: [{ type: 'hero' }], seconds: 15 }, { widgets: [{ type: 'list' }], seconds: 15 }], ticker: '' };
      await env.DB.prepare('UPDATE events SET board_theme = ? WHERE id = ?').bind(JSON.stringify(old), ev.id).run();
      expect((await board(token)).json.theme).toEqual({ v, blocks, ...rest });
      const res = await put(env, ev.id, owner.cookie, { ...old, title: '春酒' });
      expect(res.status).toBe(200);
      expect(JSON.parse((await env.DB.prepare('SELECT board_theme FROM events WHERE id = ?').bind(ev.id).first<string>('board_theme'))!)).toEqual({ v, blocks, ...rest, title: '春酒' });
    });

    it('存草稿不影響電視，發布後電視才換並清掉草稿；放棄草稿回到電視上的版面', async () => {
      const { env, ev, owner, link, board } = await setup();
      const token = await link();
      const api = (method: string, path: string, body?: unknown) => call<BoardLink>(env, method, `/api/events/${ev.id}/board/${path}`, { cookie: owner.cookie, body });
      const first = await board(token);
      const mine = { ...DEFAULT_BOARD_THEME, title: '春酒' };

      const saved = await api('PUT', 'draft?rev=0', mine);
      expect([saved.status, saved.json.rev, saved.json.draft, saved.json.theme]).toEqual([200, 1, mine, DEFAULT_BOARD_THEME]);
      expect((await board(token, first.headers.get('ETag'))).status).toBe(304);

      expect((await api('PUT', 'draft?rev=1', { ...mine, bg: 'red' })).status).toBe(400);
      const dropped = await api('DELETE', 'draft?rev=1');
      expect([dropped.json.rev, dropped.json.draft]).toEqual([2, null]);

      await api('PUT', 'draft?rev=2', mine);
      const published = await api('PUT', 'theme?rev=3', { ...mine, title: '春酒晚宴' });
      expect([published.json.rev, published.json.draft, published.json.theme.title]).toEqual([4, null, '春酒晚宴']);
      const after = await board(token, first.headers.get('ETag'));
      expect([after.status, after.json.theme.title]).toEqual([200, '春酒晚宴']);
    });

    it('別人先存過就回 409，不會蓋掉對方的；草稿一定要帶版本', async () => {
      const { env, ev, owner, link, board } = await setup();
      const token = await link();
      const api = (method: string, path: string, body?: unknown) => call<BoardLink>(env, method, `/api/events/${ev.id}/board/${path}`, { cookie: owner.cookie, body });
      expect((await api('PUT', 'draft?rev=0', { ...DEFAULT_BOARD_THEME, title: '甲' })).status).toBe(200);
      for (const [method, path] of [['PUT', 'draft?rev=0'], ['PUT', 'theme?rev=0'], ['DELETE', 'draft?rev=0'], ['PUT', 'draft']] as const) {
        const res = await api(method, path, { ...DEFAULT_BOARD_THEME, title: '乙' });
        expect([res.status, message(res)], `${method} ${path}`).toEqual([409, '剛剛有別人改了這個看板，你的調整還沒有存']);
      }
      expect((await board(token)).json.theme.title).toBe('');
      expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json.draft?.title).toBe('甲');
      const other = await seedUser(env, { username: 'bob' });
      expect((await call(env, 'PUT', `/api/events/${ev.id}/board/draft?rev=1`, { cookie: other.cookie, body: DEFAULT_BOARD_THEME })).status).toBe(404);
      expect((await call(env, 'DELETE', `/api/events/${ev.id}/board/draft?rev=1`, { cookie: other.cookie })).status).toBe(404);
    });

    it('資料庫裡的設定壞掉時看板用預設外觀', async () => {
      const { env, ev, link, board } = await setup();
      const token = await link();
      await env.DB.prepare("UPDATE events SET board_theme = '{bad' WHERE id = ?").bind(ev.id).run();
      expect((await board(token)).json.theme).toEqual(DEFAULT_BOARD_THEME);
    });
  });

  describe('看板圖片', () => {
    const PNG = 'data:image/png;base64,iVBORw0KGgo=';
    const upload = (env: ReturnType<typeof makeEnv>, id: string, cookie: string | undefined, data: unknown) =>
      call<{ id: string }>(env, 'POST', `/api/events/${id}/board/images`, { cookie, body: { data } });
    const message = (r: { json: unknown }) => (r.json as { error: { message: string } }).error.message;

    it('上傳後放進圖片輪播，看板連結與後台都拿得到圖片；刪除後看板自動拿掉這張並更新 ETag', async () => {
      const { env, ev, owner, link, board } = await setup();
      const token = await link();
      const a = (await upload(env, ev.id, owner.cookie, PNG)).json.id;
      const b = (await upload(env, ev.id, owner.cookie, 'data:image/webp;base64,UklGRg==')).json.id;
      expect(a).toMatch(/^[A-Za-z0-9_-]{16}$/);
      expect((await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json.images).toEqual([a, b]);

      const theme: BoardTheme = { ...DEFAULT_BOARD_THEME, blocks: [{ x: 0, y: 0, w: 24, h: 18, widgets: [{ type: 'list' }, { type: 'images', ids: [a, b], seconds: 8 }], seconds: 15 }] };
      expect((await call(env, 'PUT', `/api/events/${ev.id}/board/theme`, { cookie: owner.cookie, body: theme })).status).toBe(200);

      const img = await call(env, 'GET', `/api/board/${token}/images/${a}`);
      expect(img.status).toBe(200);
      expect(img.headers.get('Content-Type')).toBe('image/png');
      expect(img.headers.get('Cache-Control')).toContain('immutable');
      expect((await call(env, 'GET', `/api/events/${ev.id}/board/images/${b}`, { cookie: owner.cookie })).headers.get('Content-Type')).toBe('image/webp');

      const first = await board(token);
      expect(first.json.theme.blocks[0]!.widgets[1]).toEqual({ type: 'images', ids: [a, b], seconds: 8 });
      expect((await call(env, 'DELETE', `/api/events/${ev.id}/board/images/${a}`, { cookie: owner.cookie })).status).toBe(200);
      const after = await board(token, first.headers.get('ETag'));
      expect(after.status).toBe(200);
      expect(after.json.theme.blocks[0]!.widgets[1]).toEqual({ type: 'images', ids: [b], seconds: 8 });
      expect((await call(env, 'GET', `/api/board/${token}/images/${a}`)).status).toBe(404);

      await call(env, 'DELETE', `/api/events/${ev.id}/board/images/${b}`, { cookie: owner.cookie });
      expect((await board(token)).json.theme.blocks[0]!.widgets).toEqual([{ type: 'list' }, { type: 'images', ids: [], seconds: 8 }]);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action IN ('board_image_add', 'board_image_delete')").first('n')).toBe(4);
    });

    it('只收 PNG、JPG、WebP，200KB 內，每場最多 12 張', async () => {
      const { env, ev, owner } = await setup();
      expect(message(await upload(env, ev.id, owner.cookie, 'data:image/svg+xml;base64,PHN2Zz4='))).toBe('圖片只能是 PNG、JPG 或 WebP');
      expect(message(await upload(env, ev.id, owner.cookie, 123))).toBe('圖片只能是 PNG、JPG 或 WebP');
      expect(message(await upload(env, ev.id, owner.cookie, `data:image/png;base64,${'A'.repeat(280_000)}`))).toBe('圖片檔案太大，請小於 200KB');
      for (let i = 0; i < 12; i++) expect((await upload(env, ev.id, owner.cookie, PNG)).status).toBe(200);
      expect(message(await upload(env, ev.id, owner.cookie, PNG))).toBe('每場活動最多 12 張輪播圖片，請先刪除不用的圖片');
    });

    it('背景圖名額跟輪播圖分開：每張 600KB、最多 3 張；存進設定後看板帶出來，刪掉後變回沒有背景圖', async () => {
      const { env, ev, owner, link, board } = await setup();
      const token = await link();
      const put = (background: unknown) => call<BoardTheme>(env, 'PUT', `/api/events/${ev.id}/board/theme`, { cookie: owner.cookie, body: { ...DEFAULT_BOARD_THEME, background } });
      const bg = (data: string) => call<{ id: string }>(env, 'POST', `/api/events/${ev.id}/board/images`, { cookie: owner.cookie, body: { data, kind: 'bg' } });
      const big = `data:image/webp;base64,${Buffer.from(Uint8Array.from({ length: 600 * 1024 }, (_, i) => i % 251)).toString('base64')}`;
      const id = (await bg(big)).json.id;
      expect(message(await bg(`data:image/webp;base64,${'A'.repeat(820_000)}`))).toBe('圖片檔案太大，請小於 600KB');
      expect((await bg(PNG)).status).toBe(200);
      expect((await bg(PNG)).status).toBe(200);
      expect(message(await bg(PNG))).toBe('每場活動最多 3 張背景圖，請先刪除不用的圖片');
      const slide = (await upload(env, ev.id, owner.cookie, PNG)).json.id;
      const l = (await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json;
      expect([l.images, l.backgrounds.length, l.backgrounds[0]]).toEqual([[slide], 3, id]);

      const background = { image: id, fit: 'cover', dim: 30 };
      expect((await put(background)).status).toBe(200);
      expect((await board(token)).json.theme.background).toEqual(background);
      const got = Buffer.from(await env.DB.prepare('SELECT data FROM board_images WHERE id = ?').bind(id).first<string>('data') ?? '', 'base64');
      expect(got.length).toBe(600 * 1024);
      for (const bad of ['x', { ...background, image: '../x' }, { ...background, fit: 'tile' }, { ...background, dim: 81 }, { ...background, dim: 1.5 }]) {
        expect(message(await put(bad))).toBe('背景圖設定格式不對');
      }
      await call(env, 'DELETE', `/api/events/${ev.id}/board/images/${id}`, { cookie: owner.cookie });
      expect((await board(token)).json.theme.background).toBeNull();
    });

    it('別人的活動回 404；看板連結只拿得到自己活動的圖片', async () => {
      const { env, ev, owner, link } = await setup();
      const id = (await upload(env, ev.id, owner.cookie, PNG)).json.id;
      const other = await seedUser(env, { username: 'bob' });
      expect((await upload(env, ev.id, other.cookie, PNG)).status).toBe(404);
      expect((await call(env, 'DELETE', `/api/events/${ev.id}/board/images/${id}`, { cookie: other.cookie })).status).toBe(404);
      expect((await call(env, 'GET', `/api/events/${ev.id}/board/images/${id}`, { cookie: other.cookie })).status).toBe(404);
      const mine = await seedEvent(env, { ownerId: other.id, name: '別場', code: 'OTHER' });
      const otherToken = (await call<BoardLink>(env, 'POST', `/api/events/${mine.id}/board`, { cookie: other.cookie })).json.token!;
      expect((await call(env, 'GET', `/api/board/${otherToken}/images/${id}`)).status).toBe(404);
      expect((await call(env, 'GET', `/api/board/${await link()}/images/${id}`)).status).toBe(200);
      const rev = () => env.DB.prepare('SELECT board_rev FROM events WHERE id = ?').bind(ev.id).first<number>('board_rev');
      const before = await rev();
      expect((await call(env, 'DELETE', `/api/events/${ev.id}/board/images/nope`, { cookie: owner.cookie })).status).toBe(404);
      expect(await rev()).toBe(before);
    });

    it('區塊只放圖片輪播、圖片被刪光後，讀回來的設定仍然可以照常儲存', async () => {
      const { env, ev, owner } = await setup();
      const id = (await upload(env, ev.id, owner.cookie, PNG)).json.id;
      const theme: BoardTheme = { ...DEFAULT_BOARD_THEME, blocks: [{ x: 0, y: 0, w: 12, h: 8, widgets: [{ type: 'images', ids: [id], seconds: 8 }], seconds: 15 }] };
      expect((await call(env, 'PUT', `/api/events/${ev.id}/board/theme`, { cookie: owner.cookie, body: theme })).status).toBe(200);
      await call(env, 'DELETE', `/api/events/${ev.id}/board/images/${id}`, { cookie: owner.cookie });
      const back = (await call<BoardLink>(env, 'GET', `/api/events/${ev.id}/board`, { cookie: owner.cookie })).json.theme;
      expect(back.blocks).toEqual([{ x: 0, y: 0, w: 12, h: 8, widgets: [{ type: 'images', ids: [], seconds: 8 }], seconds: 15 }]);
      const res = await call(env, 'PUT', `/api/events/${ev.id}/board/theme`, { cookie: owner.cookie, body: { ...back, title: '改標題' } });
      expect(res.status).toBe(200);
    });
  });
});

describe('看板即時通知', () => {
  // 假的通知中心：記錄被通知的活動，連線請求原樣回給測試檢查
  function withHub(env: Bindings) {
    const notified: string[] = [];
    const forwarded: string[] = [];
    env.BOARD_HUB = {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        changed: async () => { notified.push(id); },
        fetch: async (req: Request) => { forwarded.push(`${id} ${req.headers.get('Upgrade')}`); return new Response(null, { status: 204 }); },
      }),
    } as unknown as Bindings['BOARD_HUB'];
    return { notified, forwarded };
  }

  it('領獎、撤銷、改獎項、改外觀、重設連結都會通知這場活動的看板；非獎項關卡的刷卡不通知', async () => {
    const { env, ev, gift, owner, staff, scan, link } = await setup();
    const { notified } = withHub(env);
    await link();
    expect(notified).toEqual([ev.id]);

    const won = await scan(WANG.empNo, 2);
    expect(notified).toHaveLength(2);
    // 同一個人重刷（已領過）不會再通知
    await scan(WANG.empNo, 1);
    expect(notified).toHaveLength(2);

    const [checkin] = ev.stationIds as [string];
    await call(env, 'POST', '/api/checkin/scan', { cookie: staff.cookie, body: { stationId: checkin, code: LEE.empNo } });
    expect(notified).toHaveLength(2);

    await call(env, 'POST', '/api/checkin/void', { cookie: staff.cookie, body: { scanId: won.json.scan.id } });
    expect(notified).toHaveLength(3);

    await call(env, 'PUT', `/api/events/${ev.id}/stations/${gift}/prizes`, {
      cookie: owner.cookie, body: { prizes: [{ no: 1, name: '頭獎 MacBook', winner: null }] },
    });
    expect(notified).toHaveLength(4);
    expect(new Set(notified)).toEqual(new Set([ev.id]));
  });

  it('開關演練模式、提早開放報到會通知看板', async () => {
    const { env, ev, owner } = await setup({ startAt: Date.now() + 3600_000 });
    const { notified } = withHub(env);
    expect((await call(env, 'POST', `/api/events/${ev.id}/rehearsal`, { cookie: owner.cookie, body: { on: true } })).status).toBe(200);
    expect(notified).toEqual([ev.id]);
    expect((await call(env, 'POST', `/api/events/${ev.id}/open-now`, { cookie: owner.cookie })).status).toBe(200);
    expect(notified).toEqual([ev.id, ev.id]);
  });

  it('連結正確才轉給這場活動的通知中心；連結錯誤回 404，沒設定通知回 503', async () => {
    const { env, ev, link } = await setup();
    const token = await link();
    expect((await call(env, 'GET', `/api/board/${token}/live`)).status).toBe(503);

    const { forwarded } = withHub(env);
    const res = await call(env, 'GET', `/api/board/${token}/live`, { headers: { Upgrade: 'websocket' } });
    expect(res.status).toBe(204);
    expect(forwarded).toEqual([`${ev.id} websocket`]);

    expect((await call(env, 'GET', `/api/board/${'x'.repeat(32)}/live`)).status).toBe(404);
    expect((await call(env, 'GET', '/api/board/bad/live')).status).toBe(404);
    expect(forwarded).toHaveLength(1);
  });
});
