// 使用說明書截圖：在本機示範資料上，依角色操作真實畫面並截圖。由 make.mjs 呼叫。
import { launch } from './browser.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderSVG } from 'uqr';
import * as XLSX from 'xlsx';

const DESK = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const H = 3600_000;
const FAKE_CAM = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
const ctxOpts = vp => ({ viewport: vp, deviceScaleFactor: 2, locale: 'zh-TW', timezoneId: 'Asia/Taipei', colorScheme: 'light' });
const phoneOpts = () => ({ ...ctxOpts(PHONE), isMobile: true, hasTouch: true, permissions: ['camera'] });

/** 單機版：同一份資料庫規則，畫面不用登入 */
export async function captureDesktop({ base, out }) {
  const browser = await launch();
  try {
    const p = await (await browser.newContext(ctxOpts(DESK))).newPage();
    await p.goto(`${base}/admin/events`);
    const now = Date.now();
    const id = await p.evaluate(async body => {
      const r = await fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const { id } = await r.json();
      const d = await (await fetch(`/api/events/${id}`)).json();
      const stations = [{ id: d.stations[0].id, name: '入場報到', requireCheckin: false }, { id: d.stations[1].id, name: '春酒摸彩', requireCheckin: false, giftMode: 'prize' }];
      await fetch(`/api/events/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: d.name, startAt: d.startAt, endAt: d.endAt, version: d.version, scope: d.scope, stations }) });
      return id;
    }, { name: '2027 春酒', code: 'SPRING', startAt: now - H, endAt: now + 120 * H });
    await p.reload();
    await p.getByText('2027 春酒').waitFor();
    await p.waitForTimeout(800);
    await p.screenshot({ path: `${out}/d-events.png`, clip: { x: 0, y: 0, width: DESK.width, height: 420 } });
    await p.goto(`${base}/admin/events/${id}?tab=prizes`);
    await p.getByRole('button', { name: '得獎看板' }).click();
    await p.getByRole('link', { name: '在第二螢幕顯示看板' }).waitFor();
    await p.waitForTimeout(500);
    await p.getByRole('dialog').screenshot({ path: `${out}/d-board-link.png` });
    console.log('shot d-events, d-board-link');
  } finally {
    await browser.close();
  }
}

export async function capture({ base: BASE, out, user, pass }) {
  const OUT = resolve(out);
  mkdirSync(OUT, { recursive: true });
  const shot = async (page, name, opts = {}) => {
    await page.waitForTimeout(opts.wait ?? 500);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: !!opts.full, clip: opts.clip });
    console.log('shot', name);
  };
  const dialogShot = async (page, name) => {
    const d = page.getByRole('dialog');
    await d.waitFor();
    await page.waitForTimeout(500);
    await d.screenshot({ path: `${OUT}/${name}.png` });
    console.log('shot', name);
  };
  const apiOf = page => async (m, p, b) => {
    const r = await page.evaluate(async ([m, p, b]) => {
      const r = await fetch(`/api${p}`, { method: m, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: m === 'GET' ? undefined : JSON.stringify(b ?? {}) });
      return { status: r.status, body: await r.json().catch(() => null) };
    }, [m, p, b]);
    if (r.status >= 300) throw new Error(`${m} ${p}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const staffLogin = async (page, s) => {
    await page.goto(`${BASE}/login`);
    await page.getByLabel('報到帳號').fill(s.account);
    await page.getByLabel('PIN 碼').fill(s.pin);
    await page.getByRole('button', { name: '登入報到' }).click();
    await page.waitForURL('**/checkin/stations');
  };

  const browser = await launch(FAKE_CAM);
  try {
    /* ---------- 系統管理員登入與示範資料 ---------- */
    const a = await browser.newContext(ctxOpts(DESK));
    const ap = await a.newPage();
    await ap.goto(`${BASE}/login`);
    await ap.getByRole('tab', { name: '管理後台' }).click();
    await ap.getByLabel('帳號', { exact: true }).fill(user);
    await ap.getByLabel('密碼', { exact: true }).fill(pass);
    await shot(ap, 'a-login');
    await ap.getByRole('button', { name: '登入後台' }).click();
    await ap.waitForURL('**/admin/events');
    const api = apiOf(ap);

    // 進行中的尾牙（全公司）；明天開始、演練中的家庭日（只限台中廠）
    const now = Date.now();
    const ev = await api('POST', '/events', { name: '2026 年終尾牙', code: 'XMAS', startAt: now - H, endAt: now + 4 * H });
    const ev2 = await api('POST', '/events', { name: '2027 員工家庭日', code: 'FAMILY', startAt: now + 20 * H, endAt: now + 26 * H });
    const d2 = await api('GET', `/events/${ev2.id}`);
    await api('PUT', `/events/${ev2.id}`, {
      name: d2.name, startAt: d2.startAt, endAt: d2.endAt, version: d2.version,
      scope: { type: 'plants', plants: ['台中廠'] },
      stations: d2.stations.map(s => ({ id: s.id, name: s.name, requireCheckin: s.requireCheckin })),
    });
    await api('POST', `/events/${ev2.id}/rehearsal`, { on: true });
    // 尾牙的禮品關卡：紀念品限量 40 份，另加一個摸彩領獎關卡與 12 個獎項
    const d1 = await api('GET', `/events/${ev.id}`);
    await api('PUT', `/events/${ev.id}`, {
      name: d1.name, startAt: d1.startAt, endAt: d1.endAt, version: d1.version, scope: d1.scope,
      stations: [
        { id: d1.stations[0].id, name: '入場報到', requireCheckin: false },
        { id: d1.stations[1].id, name: '領取紀念品', requireCheckin: true, giftMode: 'souvenir', giftQuantity: 40 },
        { name: '摸彩領獎', requireCheckin: true, giftMode: 'prize' },
        { name: '現場扭蛋', requireCheckin: true, giftMode: 'draw' },
      ],
    });
    const evStations = (await api('GET', `/events/${ev.id}`)).stations;
    const prizeStation = evStations[2].id;
    const drawStation = evStations[3].id;
    const DRAW = ['電影票兩張', '星巴克禮券 500 元', '藍牙喇叭', '按摩枕', '超商禮券 300 元', '保溫杯', '行李秤', '桌上型風扇',
      '電動牙刷', '無線滑鼠', '手機支架', '捷運卡加值 200 元'];
    await api('PUT', `/events/${ev.id}/stations/${drawStation}/prizes`, {
      prizes: DRAW.map((name, i) => ({ no: i + 1, name, winner: null })),
    });
    const PRIZES = ['頭獎 iPad Air', '二獎 禮券 5,000 元', '三獎 氣炸鍋', '四獎 藍牙耳機', '五獎 禮券 2,000 元', '六獎 保溫瓶', '七獎 行動電源',
      '八獎 禮券 1,000 元', '九獎 咖啡券', '十獎 電影票', '十一獎 雨傘', '十二獎 環保餐具'];
    const WINNERS = ['001017', '001004', '001023', '001011', '001026', '001002', '001019', '001008', '001014', '001021'];
    await api('PUT', `/events/${ev.id}/stations/${prizeStation}/prizes`, {
      prizes: PRIZES.map((name, i) => ({ no: i + 1, name, winner: WINNERS[i] ?? null })),
    });
    // 陳大同（001003）同時是兩場活動的工作人員，用來示範掃識別證登入時選場次
    const staff = await api('POST', `/events/${ev.id}/staff`, { holders: ['王小明', '李小華', '001003', '林美玲'] });
    const staff2 = await api('POST', `/events/${ev2.id}/staff`, { holders: ['001003', '蔡宗翰'] });

    const codes = Array.from({ length: 45 }, (_, i) => String(1001 + i).padStart(6, '0'));
    {
      const sctx = await browser.newContext(ctxOpts(DESK));
      const sp = await sctx.newPage();
      await staffLogin(sp, staff[1]);
      const me = await apiOf(sp)('GET', '/me');
      const [ck, gift, prize, draw] = me.stations;
      for (const c of codes.slice(0, 28)) await apiOf(sp)('POST', '/checkin/scan', { stationId: ck.id, code: c });
      for (const c of codes.slice(0, 12)) await apiOf(sp)('POST', '/checkin/scan', { stationId: gift.id, code: c });
      for (const c of ['001017', '001004', '001023']) await apiOf(sp)('POST', '/checkin/scan', { stationId: prize.id, code: c });
      for (const [c, no] of [['001005', 1], ['001006', 3], ['001007', 6]]) await apiOf(sp)('POST', '/checkin/scan', { stationId: draw.id, code: c, prizeNo: no });
      await sctx.close();
      const sctx2 = await browser.newContext(ctxOpts(DESK));
      const sp2 = await sctx2.newPage();
      await staffLogin(sp2, staff2[1]);
      const me2 = await apiOf(sp2)('GET', '/me');
      for (const c of codes.slice(0, 5)) await apiOf(sp2)('POST', '/checkin/scan', { stationId: me2.stations[0].id, code: c });
      await sctx2.close();
    }

    /* ---------- 活動承辦人 ---------- */
    await ap.goto(`${BASE}/admin/events`);
    await shot(ap, 'a-events', { wait: 1200 });

    await ap.getByRole('button', { name: '建立活動' }).click();
    await ap.getByLabel('活動名稱').fill('2027 春酒');
    await ap.getByLabel('帳號代碼').fill('SPRING');
    await shot(ap, 'e-create');
    await ap.getByRole('button', { name: '取消' }).click();

    const tab = async (id, t, name, opts) => { await ap.goto(`${BASE}/admin/events/${id}?tab=${t}`); await shot(ap, name, { wait: 1500, ...opts }); };
    await tab(ev.id, 'overview', 'e-overview');
    await ap.goto(`${BASE}/admin/events/${ev.id}?tab=roster`);
    await ap.locator('tbody tr').filter({ hasText: '001001' }).waitFor();
    await ap.locator('tbody tr').filter({ hasText: '001001' }).getByRole('button', { name: '撤銷' }).click();
    await dialogShot(ap, 'e-roster-void');
    await ap.getByRole('dialog').getByRole('button', { name: '取消' }).click();
    await ap.getByRole('button', { name: '未通過' }).click();
    await shot(ap, 'e-roster-pending');

    const [dl] = await Promise.all([ap.waitForEvent('download'), ap.getByRole('button', { name: '紙本簽到表' }).click()]);
    await dl.saveAs(`${OUT}/paper.xlsx`);

    await tab(ev.id, 'staff', 'e-staff');
    await ap.getByLabel('使用人工號或姓名（一行一位）').fill('001005\n黃淑芬');
    await shot(ap, 'e-staff-form');
    await ap.getByRole('button', { name: /產生 2 組帳號/ }).click();
    await ap.getByRole('dialog').waitFor();
    await shot(ap, 'e-slips', { wait: 800 });
    await ap.getByRole('button', { name: '關閉' }).click();
    await ap.getByRole('button', { name: '更換使用人' }).first().click();
    await dialogShot(ap, 'e-rename');
    await ap.getByRole('button', { name: '取消' }).click();
    await tab(ev.id, 'settings', 'e-settings', { full: true });
    await tab(ev.id, 'prizes', 'e-prizes', { full: true });
    await ap.getByLabel('關卡').click();
    await ap.getByRole('option', { name: '現場扭蛋' }).click();
    await shot(ap, 'e-prizes-draw', { wait: 1200, full: true });

    // 得獎看板：建立連結、電視畫面、排版畫面
    await ap.goto(`${BASE}/admin/events/${ev.id}?tab=prizes`);
    await ap.getByRole('button', { name: '得獎看板' }).click();
    await ap.getByRole('button', { name: '建立看板連結' }).click();
    const boardUrl = await ap.getByLabel('看板連結').inputValue();
    await ap.waitForTimeout(3500); // 等「已建立看板連結」提示消失
    await dialogShot(ap, 'e-board-link');
    await ap.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
    const tv = await browser.newContext({ ...ctxOpts({ width: 1920, height: 1080 }), deviceScaleFactor: 1 });
    const tp = await tv.newPage();
    await tp.goto(boardUrl);
    await tp.getByText('頭獎 iPad Air').first().waitFor();
    await shot(tp, 'b-board', { wait: 2500 });

    // 自己排的版面：背景圖、標題、公告、倒數、贊助圖片、跑馬燈、全螢幕恭喜
    const picture = async (w, h, body) => {
      const p = await browser.newPage({ viewport: { width: w, height: h } });
      await p.setContent(`<html><body style="margin:0;height:${h}px;overflow:hidden;font-family:'Microsoft JhengHei',sans-serif;${body}</body></html>`);
      const jpg = (await p.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
      await p.close();
      return `data:image/jpeg;base64,${jpg}`;
    };
    const img = await api('POST', `/events/${ev.id}/board/images`, { data: await picture(1280, 720, `display:grid;place-items:center;text-align:center;background:linear-gradient(135deg,#FFF1C1,#FFD24A);color:#5C0A0F">
      <div><div style="font-size:64px;font-weight:900;letter-spacing:8px">感謝贊助</div><div style="font-size:120px;font-weight:900;margin:24px 0">福委會加碼現金獎</div>
      <div style="font-size:56px;font-weight:700">總額 100,000 元</div></div>`) });
    const glow = Array.from({ length: 40 }, (_, i) => `<i style="position:absolute;left:${(i * 487) % 1920}px;top:${(i * 311) % 1080}px;width:${40 + (i * 37) % 140}px;aspect-ratio:1;border-radius:50%;background:rgba(255,210,74,${.08 + (i % 5) * .05})"></i>`).join('');
    const back = await api('POST', `/events/${ev.id}/board/images`, { kind: 'bg', data: await picture(1920, 1080, `background:radial-gradient(circle at 50% 0,#A3121F,#3A0509)">${glow}`) });
    const cur = (await api('GET', `/events/${ev.id}/board`)).theme;
    const block = (x, y, w, h, ...widgets) => ({ x, y, w, h, widgets, seconds: 15 });
    await api('PUT', `/events/${ev.id}/board/theme`, {
      ...cur, preset: 'redgold', bg: '#5C0A0F', primary: '#C8102E', accent: '#B07D12',
      title: '2026 年終尾牙 摸彩大會', subtitle: '感謝大家一年的辛勞', background: { image: back.id, fit: 'cover', dim: 0 },
      blocks: [
        block(3, 1, 18, 2, { type: 'title', align: 'center' }),
        block(0, 3, 10, 14, { type: 'hero' }),
        block(10, 3, 14, 8, { type: 'list' }),
        block(10, 11, 7, 6, { type: 'images', ids: [img.id], seconds: 8 }),
        block(17, 11, 7, 6, { type: 'countdown', label: '距離頭獎開抽', at: now + 2 * H, done: '頭獎開抽！' }, { type: 'notice', title: '領獎地點', text: '請到舞台右側服務台出示識別證領獎' }),
        block(0, 17, 24, 1, { type: 'ticker', text: '感謝福委會加碼贊助　｜　領獎請到舞台右側服務台　｜　祝大家新年快樂、闔家平安' }),
      ],
      reveal: 'fullscreen',
    });
    await ap.setViewportSize({ width: 1440, height: 900 });
    await ap.goto(`${BASE}/admin/events/${ev.id}?tab=prizes`);
    await ap.getByRole('button', { name: '得獎看板' }).click();
    await ap.getByRole('button', { name: '外觀與版面' }).click();
    const styleDialog = ap.getByRole('dialog', { name: '看板外觀與版面' });
    await styleDialog.waitFor();
    const styleShot = async name => { await ap.waitForTimeout(1500); await styleDialog.screenshot({ path: `${OUT}/${name}.png` }); console.log('shot', name); };
    await styleShot('e-board-zones');
    await styleDialog.getByRole('tab', { name: '外觀' }).click();
    await styleShot('e-board-style');
    await styleDialog.getByRole('button', { name: '關閉' }).click();
    await ap.setViewportSize(DESK);

    await tp.reload();
    await tp.getByText('2026 年終尾牙 摸彩大會').waitFor();
    await shot(tp, 'b-board-custom', { wait: 3000 });
    {
      const rctx = await browser.newContext(ctxOpts(DESK));
      const rp = await rctx.newPage();
      await staffLogin(rp, staff[1]);
      await apiOf(rp)('POST', '/checkin/scan', { stationId: drawStation, code: '001013', prizeNo: 8 });
      await rctx.close();
    }
    await tp.getByText('桌上型風扇').first().waitFor({ timeout: 10_000 });
    await shot(tp, 'b-reveal', { wait: 2500 });
    await tv.close();

    // 春酒摸彩：同一個獎項多位得獎人，設定名額後逐一登記
    {
      const party = await api('POST', '/events', { name: '2027 春酒', code: 'SPRING', startAt: now - H, endAt: now + 120 * H });
      const d = await api('GET', `/events/${party.id}`);
      await api('PUT', `/events/${party.id}`, {
        name: d.name, startAt: d.startAt, endAt: d.endAt, version: d.version, scope: d.scope,
        stations: [{ id: d.stations[0].id, name: '入場報到', requireCheckin: false }, { id: d.stations[1].id, name: '春酒摸彩', requireCheckin: false, giftMode: 'prize' }],
      });
      const station = (await api('GET', `/events/${party.id}`)).stations[1].id;
      const quotas = [['頭獎 iPad Air', 1], ['二獎 掃地機器人', 3], ['三獎 禮券 1,000 元', 10]];
      const slots = quotas.flatMap(([name, n]) => Array(n).fill(name));
      await api('PUT', `/events/${party.id}/stations/${station}/prizes`, { prizes: slots.map((name, i) => ({ no: i + 1, name, winner: null })) });
      await ap.goto(`${BASE}/admin/events/${party.id}?tab=prizes`);
      await ap.getByRole('link', { name: '登記得獎人' }).click();
      await ap.getByRole('button', { name: /^三獎/ }).click();
      for (const code of ['001012', '001031', '001008', '001040']) {
        const done = ap.waitForResponse(r => r.url().includes('/winners'));
        await ap.keyboard.type(code);
        await ap.keyboard.press('Enter');
        await done;
        await ap.waitForTimeout(300);
      }
      await shot(ap, 'e-register');
      await tab(party.id, 'prizes', 'e-quota');
    }

    await ap.goto(`${BASE}/admin/events/${ev2.id}?tab=overview`);
    await shot(ap, 'e-open-now', { wait: 1500, clip: { x: 0, y: 0, width: DESK.width, height: 400 } });
    await tab(ev2.id, 'settings', 'e-settings-rehearsal', { full: true });
    await ap.goto(`${BASE}/admin/events/${ev2.id}?tab=roster`);
    await ap.getByRole('button', { name: '臨時加入人員' }).click();
    await ap.getByLabel('工號').fill('001035');
    await ap.getByRole('button', { name: '查詢' }).click();
    await ap.getByText('請確認是這位員工').waitFor();
    await dialogShot(ap, 'e-add-member');
    await ap.getByRole('button', { name: '確認加入' }).click();
    await ap.getByText('臨時加入', { exact: true }).waitFor();

    // 後台直接掃描報到
    await ap.goto(`${BASE}/admin/events/${ev.id}?tab=overview`);
    await ap.getByRole('link', { name: '掃描報到' }).click();
    await ap.waitForURL('**/checkin/stations');
    await ap.getByText('入場報到').first().click();
    await ap.waitForURL('**/checkin?station=*');
    await ap.waitForTimeout(1500);
    if (await ap.getByRole('button', { name: '掃描槍' }).count()) await ap.getByRole('button', { name: '掃描槍' }).click();
    const deskInput = ap.getByPlaceholder('等待掃描…');
    await deskInput.fill('001030');
    await deskInput.press('Enter');
    const deskOverlay = ap.locator('[role=alert]').filter({ hasText: '點一下畫面繼續' });
    await deskOverlay.waitFor({ timeout: 8000 });
    await deskOverlay.click();
    await shot(ap, 'e-scan', { wait: 600 });

    /* ---------- 系統管理員 ---------- */
    await ap.goto(`${BASE}/admin/employees`);
    await shot(ap, 'a-employees', { wait: 1200 });
    const rows = codes.slice(0, 44).map((c, i) => ({ 部門: i < 11 ? '人資室' : i < 22 ? '製造一課' : i < 33 ? '資訊室' : '品保課', 工號: c, 廠別: i < 33 ? '台中廠' : '高雄廠', 姓名: `員工${i}` }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), '員工資料');
    writeFileSync(`${OUT}/import.xlsx`, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    await ap.locator('input[type=file]').setInputFiles(`${OUT}/import.xlsx`);
    await ap.getByRole('dialog').waitFor();
    await shot(ap, 'a-import-preview', { wait: 1000 });
    await ap.getByRole('button', { name: '取消' }).click();
    await ap.getByRole('dialog').waitFor({ state: 'detached' });
    await ap.getByRole('button', { name: '新增員工' }).click();
    const empDialog = ap.getByRole('dialog');
    await empDialog.getByLabel('工號').fill('001046');
    await empDialog.getByLabel('姓名').fill('周子晴');
    await empDialog.getByLabel('部門').fill('資訊室');
    await empDialog.getByLabel('廠別').fill('台中廠');
    await dialogShot(ap, 'a-employee-new');
    await empDialog.getByRole('button', { name: '取消' }).click();

    await ap.goto(`${BASE}/admin/accounts`);
    await ap.waitForTimeout(800);
    await ap.getByRole('button', { name: '新增承辦人' }).click();
    await ap.getByLabel('名稱').fill('彰化廠福委會');
    await ap.getByLabel('登入帳號').fill('welfare');
    await dialogShot(ap, 'a-account-new');
    await ap.getByRole('dialog').getByRole('button', { name: '新增' }).click();
    await ap.getByText('密碼只會顯示這一次').waitFor();
    await dialogShot(ap, 'a-account-password');
    await ap.getByRole('button', { name: '我記下來了' }).click();
    await shot(ap, 'a-accounts', { wait: 800 });

    // 修改密碼與通行金鑰：用 Chromium 的虛擬驗證器代替 Face ID／指紋
    const cdp = await a.newCDPSession(ap);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    const keyMenu = async item => {
      await ap.getByRole('button', { name: '密碼與通行金鑰' }).click();
      await ap.getByRole('menuitem', { name: item }).waitFor();
    };
    await keyMenu('修改密碼');
    await shot(ap, 'a-key-menu', { clip: { x: DESK.width - 420, y: 0, width: 420, height: 200 } });
    await ap.getByRole('menuitem', { name: '修改密碼' }).click();
    await dialogShot(ap, 'a-password');
    await ap.getByRole('dialog').getByRole('button', { name: '取消' }).click();
    await keyMenu('通行金鑰');
    await ap.getByRole('menuitem', { name: '通行金鑰' }).click();
    await ap.getByRole('dialog').getByText('還沒有新增通行金鑰').waitFor();
    await ap.getByRole('button', { name: '新增通行金鑰' }).click();
    await ap.getByRole('dialog').getByText(/新增於/).waitFor({ timeout: 15_000 });
    await dialogShot(ap, 'a-passkeys');
    await ap.getByRole('dialog').getByRole('button', { name: '關閉' }).click();

    await ap.goto(`${BASE}/admin/audit`);
    await shot(ap, 'a-audit', { wait: 1200 });
    await a.close();

    /* ---------- 報到人員（手機） ---------- */
    const m = await browser.newContext(phoneOpts());
    const mp = await m.newPage();
    await mp.goto(`${BASE}/login`);
    await mp.getByRole('button', { name: '掃描 QR code 登入' }).click();
    await mp.locator('video').first().waitFor({ timeout: 10_000 });
    await shot(mp, 's-login-camera', { wait: 1500 });
    await mp.getByRole('button', { name: '取消掃描' }).click();
    await mp.getByLabel('報到帳號').fill(staff[0].account);
    await mp.getByLabel('PIN 碼').fill(staff[0].pin);
    await shot(mp, 's-login');
    await mp.getByRole('button', { name: '登入報到' }).click();
    await mp.waitForURL('**/checkin/stations');
    await shot(mp, 's-stations', { wait: 1000 });
    await mp.getByText('入場報到').first().click();
    await mp.waitForURL('**/checkin?station=*');
    await mp.waitForTimeout(2500);
    await shot(mp, 's-camera');
    await mp.getByRole('button', { name: '掃描槍' }).click();
    await shot(mp, 's-scanner');
    const overlay = mp.locator('[role=alert]').filter({ hasText: '點一下畫面繼續' });
    const scan = async (page, code, name) => {
      const input = page.getByPlaceholder('等待掃描…');
      await input.fill(code);
      await input.press('Enter');
      const o = page.locator('[role=alert]').filter({ hasText: '點一下畫面繼續' });
      await o.waitFor({ timeout: 8000 });
      if (name) await shot(page, name, { wait: 250 });
      await o.click();
      await page.waitForTimeout(300);
    };
    await scan(mp, '001040', 's-ok');
    await scan(mp, '001001', 's-dup');
    await scan(mp, '999999', 's-error');
    await mp.getByRole('button', { name: '手動' }).click();
    await mp.getByLabel('姓名或工號').fill('胡家');
    await shot(mp, 's-manual', { wait: 800 });
    await mp.getByRole('button', { name: '掃描槍' }).click();
    await mp.waitForTimeout(400);
    await m.setOffline(true);
    await scan(mp, '001041', 's-queued');
    await scan(mp, '001042');
    await shot(mp, 's-offline', { wait: 600, full: true });
    await m.setOffline(false);
    await mp.locator('.MuiSnackbar-root').filter({ hasText: /已補送/ }).waitFor({ timeout: 25_000 });
    await shot(mp, 's-replayed', { wait: 300, full: true });
    await overlay.waitFor({ state: 'detached' }).catch(() => {});
    await mp.getByRole('button', { name: '撤銷' }).first().click();
    await shot(mp, 's-void', { wait: 400 });
    await mp.getByRole('dialog').getByRole('button', { name: '取消' }).click();

    // 禮品關卡：領獎、不在得獎名單、離線時不能登記
    const station = async id => {
      await mp.goto(`${BASE}/checkin?station=${id}`);
      await mp.getByRole('button', { name: '掃描槍' }).click();
      await mp.waitForTimeout(800);
    };
    await station(prizeStation);
    await scan(mp, '001008', 's-prize');
    await scan(mp, '001020', 's-not-winner');
    await station(d1.stations[1].id);
    await shot(mp, 's-souvenir', { wait: 400 });
    await m.setOffline(true);
    await scan(mp, '001015', 's-gift-offline');
    await m.setOffline(false);

    // 現場抽：刷卡後輸入扭蛋編號，查到獎項再確認
    const drawScan = async (code, no) => {
      const input = mp.getByPlaceholder('等待掃描…');
      await input.fill(code);
      await input.press('Enter');
      const box = mp.getByLabel('扭蛋上的編號');
      await box.waitFor({ timeout: 8000 });
      await box.fill(String(no));
    };
    const next = mp.getByRole('button', { name: '下一步' });
    await station(drawStation);
    await drawScan('001009', 5);
    await shot(mp, 's-draw', { wait: 400 });
    await next.click();
    await mp.getByRole('button', { name: '確認登記' }).click();
    await overlay.waitFor({ timeout: 8000 });
    await shot(mp, 's-draw-ok', { wait: 250 });
    await overlay.click();
    await mp.waitForTimeout(300);
    await drawScan('001012', 1);
    await next.click();
    await mp.getByRole('dialog').getByRole('alert').waitFor({ timeout: 8000 });
    await shot(mp, 's-draw-taken', { wait: 400 });
    await m.close();

    /* ---------- 掃識別證登入（模擬鏡頭播放 001003 的 QR code） ---------- */
    const gp = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await gp.setContent(`<html><body style="margin:0;background:#9a9a9a;display:grid;place-items:center;height:480px"><div style="background:#fff;padding:14px;width:220px">${renderSVG('001003')}</div></body></html>`);
    const jpg = await gp.screenshot({ type: 'jpeg', quality: 85 });
    await gp.close();
    const cam = `${OUT}/badge.mjpeg`;
    writeFileSync(cam, Buffer.concat(Array(30).fill(jpg)));
    const bb = await launch([...FAKE_CAM, `--use-file-for-fake-video-capture=${cam}`]);
    try {
      const bctx = await bb.newContext(phoneOpts());
      const bp = await bctx.newPage();
      await bp.goto(`${BASE}/login`);
      await bp.getByRole('button', { name: '掃描 QR code 登入' }).click();
      await bp.getByText('請選擇要登入的活動').waitFor({ timeout: 15_000 });
      await shot(bp, 's-badge-choose', { wait: 600 });
      await bp.getByRole('button', { name: /員工家庭日/ }).click();
      await bp.waitForURL('**/checkin/stations');
      await bp.getByText('入場報到').first().click();
      await bp.waitForURL('**/checkin?station=*');
      await bp.waitForTimeout(1500);
      await bp.getByRole('button', { name: '掃描槍' }).click();
      await scan(bp, '001010', 's-rehearsal');
    } finally {
      await bb.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
}
