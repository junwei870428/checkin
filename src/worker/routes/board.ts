import { Hono, type Context } from 'hono';
import { BOARD_TOKEN, parseBoardTheme, storedBoardTheme, withImages, type BoardData, type BoardLink, type BoardStation } from '../../shared/board';
import { BOARD_IMAGE_ID, BOARD_IMAGE_LIMITS, type BoardImageKind } from '../../shared/board-layout';
import { eventPhase } from '../../shared/event';
import { EVENT_COLUMNS, loadEventFor, toEventRecord, type EventRow } from '../access';
import { audit, eventLabel } from '../audit';
import { notifyBoard } from '../boardHub';
import { requireAuth, requireUser } from '../auth';
import { b64urlEncode, randomBytes } from '../crypto';
import { apiError, type AppEnv } from '../env';

const NOT_FOUND = '看板連結無效，請向活動承辦人索取新的連結';
// SVG 直接開啟時能執行程式，輪播圖片只收點陣圖
const IMAGE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

async function loadImages(db: D1Database, eventId: string) {
  const { results } = await db.prepare('SELECT id, kind FROM board_images WHERE event_id = ? ORDER BY created_at').bind(eventId).all<{ id: string; kind: BoardImageKind }>();
  const of = (kind: BoardImageKind) => results.filter(r => r.kind === kind).map(r => r.id);
  return { all: new Set(results.map(r => r.id)), images: of('slide'), backgrounds: of('bg') };
}

/** 後台要的看板資料：連結、發布中的設定、草稿與圖庫 */
async function loadLink(db: D1Database, eventId: string): Promise<BoardLink> {
  const row = (await db.prepare('SELECT board_token, board_theme, board_draft, board_design_rev FROM events WHERE id = ?').bind(eventId)
    .first<{ board_token: string | null; board_theme: string | null; board_draft: string | null; board_design_rev: number }>())!;
  const { all, images, backgrounds } = await loadImages(db, eventId);
  return {
    token: row.board_token, theme: withImages(storedBoardTheme(row.board_theme), all), draft: row.board_draft === null ? null : withImages(storedBoardTheme(row.board_draft), all),
    rev: row.board_design_rev, images, backgrounds,
  };
}

const stale = (c: Context<AppEnv>) => apiError(c, 409, 'stale', '剛剛有別人改了這個看板，你的調整還沒有存');
/** 開啟編輯畫面時拿到的 rev；沒帶是 null */
const designRev = (c: Context<AppEnv>) => (/^\d+$/.test(c.req.query('rev') ?? '') ? Number(c.req.query('rev')) : null);

async function saveDraft(c: Context<AppEnv>, eventId: string, draft: string | null) {
  const res = await c.env.DB.prepare('UPDATE events SET board_draft = ?, board_design_rev = board_design_rev + 1 WHERE id = ? AND board_design_rev = ?')
    .bind(draft, eventId, designRev(c)).run();
  return res.meta.changes ? c.json(await loadLink(c.env.DB, eventId)) : stale(c);
}

/** 回傳圖片本體；網址裡的 id 不會重複使用，可以長期快取 */
async function sendImage(c: Context<AppEnv>, eventId: string, imageId: string) {
  if (!BOARD_IMAGE_ID.test(imageId)) return apiError(c, 404, 'not_found', '找不到這張圖片');
  const img = await c.env.DB.prepare('SELECT mime, data FROM board_images WHERE id = ? AND event_id = ?').bind(imageId, eventId).first<{ mime: string; data: string }>();
  if (!img) return apiError(c, 404, 'not_found', '找不到這張圖片');
  // 用迴圈逐字轉：Uint8Array.from 加函式在 600KB 的圖要 45 毫秒，會超過免費方案每次 10 毫秒的運算上限，這樣約 2 毫秒
  const raw = atob(img.data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return c.body(bytes, 200, { 'Content-Type': img.mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
}

export const boardRoutes = new Hono<AppEnv>()
  .get('/events/:id/board', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    return c.json(await loadLink(c.env.DB, r.event.id));
  })

  // 產生或重新產生看板連結，舊連結立即失效
  .post('/events/:id/board', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const token = b64urlEncode(randomBytes(24));
    await c.env.DB.prepare('UPDATE events SET board_token = ? WHERE id = ?').bind(token, r.event.id).run();
    notifyBoard(c, r.event.id);
    await audit(c, 'board_link_reset', eventLabel(r.event), r.event.id);
    return c.json(await loadLink(c.env.DB, r.event.id));
  })

  // 發布：電視換成這份設定，草稿清掉。board_rev +1，開著的看板下次輪詢就會套用
  // 部署時還開著的舊版後台不會帶 rev，照舊直接覆蓋
  .put('/events/:id/board/theme', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const p = parseBoardTheme(await c.req.json().catch(() => null));
    if (!p.ok) return apiError(c, 400, 'bad_request', p.message);
    const rev = designRev(c);
    const res = await c.env.DB.prepare(
      `UPDATE events SET board_theme = ?, board_draft = NULL, board_rev = board_rev + 1, board_design_rev = board_design_rev + 1
        WHERE id = ? AND (? IS NULL OR board_design_rev = ?)`,
    ).bind(JSON.stringify(p.theme), r.event.id, rev, rev).run();
    if (!res.meta.changes) return stale(c);
    notifyBoard(c, r.event.id);
    await audit(c, 'board_theme_update', eventLabel(r.event), r.event.id);
    return c.json(await loadLink(c.env.DB, r.event.id));
  })

  // 存草稿：只有後台看得到，電視不變
  .put('/events/:id/board/draft', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const p = parseBoardTheme(await c.req.json().catch(() => null));
    if (!p.ok) return apiError(c, 400, 'bad_request', p.message);
    return saveDraft(c, r.event.id, JSON.stringify(p.theme));
  })

  // 放棄草稿，回到電視上的版面
  .delete('/events/:id/board/draft', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    return saveDraft(c, r.event.id, null);
  })

  // 輪播圖或背景圖：上傳後回傳 id，放進看板設定才會顯示
  .post('/events/:id/board/images', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const b = await c.req.json().catch(() => null) as { data?: unknown; kind?: unknown } | null;
    const kind: BoardImageKind = b?.kind === 'bg' ? 'bg' : 'slide';
    const limit = BOARD_IMAGE_LIMITS[kind];
    const m = typeof b?.data === 'string' ? IMAGE.exec(b.data) : null;
    if (!m) return apiError(c, 400, 'bad_request', '圖片只能是 PNG、JPG 或 WebP');
    const [, mime, data] = m as unknown as [string, string, string];
    if (Math.floor(data.length * 3 / 4) > limit.bytes) return apiError(c, 400, 'bad_request', `圖片檔案太大，請小於 ${limit.bytes / 1024}KB`);
    const id = b64urlEncode(randomBytes(12));
    // 張數上限跟新增寫在同一句，同時上傳也不會超過
    const res = await c.env.DB.prepare(
      `INSERT INTO board_images (id, event_id, mime, data, created_at, kind)
       SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM board_images WHERE event_id = ? AND kind = ?) < ?`,
    ).bind(id, r.event.id, mime, data, Date.now(), kind, r.event.id, kind, limit.count).run();
    if (!res.meta.changes) return apiError(c, 400, 'bad_request', `每場活動最多 ${limit.count} 張${limit.label}，請先刪除不用的圖片`);
    await audit(c, 'board_image_add', eventLabel(r.event), r.event.id);
    return c.json({ id });
  })

  .get('/events/:id/board/images/:imageId', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    return sendImage(c, r.event.id, c.req.param('imageId'));
  })

  // 刪除後看板上的圖片輪播自動拿掉這張
  .delete('/events/:id/board/images/:imageId', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const imageId = c.req.param('imageId');
    // 圖片存在才更新版本號，刪不存在的圖片不會讓所有看板重新下載
    const [, del] = await c.env.DB.batch([
      c.env.DB.prepare('UPDATE events SET board_rev = board_rev + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM board_images WHERE id = ? AND event_id = ?)')
        .bind(r.event.id, imageId, r.event.id),
      c.env.DB.prepare('DELETE FROM board_images WHERE id = ? AND event_id = ?').bind(imageId, r.event.id),
    ]);
    if (!del!.meta.changes) return apiError(c, 404, 'not_found', '找不到這張圖片');
    notifyBoard(c, r.event.id);
    await audit(c, 'board_image_delete', eventLabel(r.event), r.event.id);
    return c.json({ ok: true });
  })

  .get('/board/:token/images/:imageId', async c => {
    const token = c.req.param('token');
    if (!BOARD_TOKEN.test(token)) return apiError(c, 404, 'not_found', NOT_FOUND);
    const id = await c.env.DB.prepare('SELECT id FROM events WHERE board_token = ?').bind(token).first<string>('id');
    if (!id) return apiError(c, 404, 'not_found', NOT_FOUND);
    return sendImage(c, id, c.req.param('imageId'));
  })

  // 開著的看板連進來等通知；資料一變就收到 changed，再自己重新讀取
  .get('/board/:token/live', async c => {
    const token = c.req.param('token');
    if (!BOARD_TOKEN.test(token)) return apiError(c, 404, 'not_found', NOT_FOUND);
    const id = await c.env.DB.prepare('SELECT id FROM events WHERE board_token = ?').bind(token).first<string>('id');
    if (!id) return apiError(c, 404, 'not_found', NOT_FOUND);
    const ns = c.env.BOARD_HUB;
    if (!ns) return apiError(c, 503, 'unavailable', '即時通知未啟用');
    return ns.get(ns.idFromName(id)).fetch(c.req.raw);
  })

  // 公開的唯讀資料：只有獎項、得獎人姓名、部門（設定要顯示才送）與看板外觀，不含工號
  .get('/board/:token', async c => {
    const token = c.req.param('token');
    if (!BOARD_TOKEN.test(token)) return apiError(c, 404, 'not_found', NOT_FOUND);
    const db = c.env.DB;
    const row = await db.prepare(`SELECT ${EVENT_COLUMNS}, board_rev, board_theme FROM events WHERE board_token = ?`).bind(token).first<EventRow & { board_rev: number; board_theme: string | null }>();
    if (!row) return apiError(c, 404, 'not_found', NOT_FOUND);
    const ev = toEventRecord(row);
    const rehearsal = eventPhase(ev, Date.now()) === 'rehearsal';
    // 活動設定、得獎紀錄與演練狀態都沒變時回 304，不重查完整清單
    const etag = `"${ev.version}-${row.board_rev}-${rehearsal ? 1 : 0}"`;
    c.header('ETag', etag);
    c.header('Cache-Control', 'no-store');
    // Cloudflare 壓縮回應時會把 ETag 改成 W/"…"，比對時去掉
    if (c.req.header('If-None-Match')?.replace(/^W\//, '') === etag) return c.body(null, 304);
    const { results } = await db.prepare(
      // 事先指定的關卡以填好的得獎人為準，只認本人的領獎紀錄：演練領過再換人時，舊的演練紀錄還在
      `SELECT s.id AS stationId, s.name AS stationName, s.prize_draw AS draw, p.no, p.name, e.name AS winnerName, e.dept AS winnerDept, x.scanned_at AS at
         FROM stations s
         JOIN prizes p ON p.station_id = s.id
         LEFT JOIN scans x ON x.station_id = p.station_id AND x.prize_no = p.no AND x.rehearsal = ? AND x.voided_at IS NULL
                          AND (s.prize_draw = 1 OR x.emp_no = p.winner)
         LEFT JOIN employees e ON e.emp_no = COALESCE(p.winner, x.emp_no)
        WHERE s.event_id = ? AND s.kind = 'gift' AND s.gift_mode = 'prize'
        ORDER BY s.sort_order, s.rowid, p.no`,
    ).bind(rehearsal ? 1 : 0, ev.id).all<{
      stationId: string; stationName: string; draw: number; no: number; name: string; winnerName: string | null; winnerDept: string | null; at: number | null;
    }>();
    const theme = withImages(storedBoardTheme(row.board_theme), (await loadImages(db, ev.id)).all);
    const stations: BoardStation[] = [];
    for (const x of results) {
      let st = stations.at(-1);
      if (st?.id !== x.stationId) stations.push((st = { id: x.stationId, name: x.stationName, draw: x.draw === 1, prizes: [] }));
      st.prizes.push({ no: x.no, name: x.name, winnerName: x.winnerName, winnerDept: theme.showDept ? x.winnerDept : null, at: x.at });
    }
    const body: BoardData = { event: { name: ev.name }, rehearsal, stations, theme };
    return c.json(body);
  });
