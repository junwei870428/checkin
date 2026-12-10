import { Hono } from 'hono';
import { BOARD_TOKEN, parseBoardTheme, storedBoardTheme, type BoardData, type BoardLink, type BoardStation } from '../../shared/board';
import { eventPhase } from '../../shared/event';
import { EVENT_COLUMNS, loadEventFor, toEventRecord, type EventRow } from '../access';
import { audit, eventLabel } from '../audit';
import { requireAuth, requireUser } from '../auth';
import { b64urlEncode, randomBytes } from '../crypto';
import { apiError, type AppEnv } from '../env';

const NOT_FOUND = '看板連結無效，請向活動承辦人索取新的連結';

export const boardRoutes = new Hono<AppEnv>()
  .get('/events/:id/board', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const row = await c.env.DB.prepare('SELECT board_token, board_theme FROM events WHERE id = ?').bind(r.event.id)
      .first<{ board_token: string | null; board_theme: string | null }>();
    const body: BoardLink = { token: row?.board_token ?? null, theme: storedBoardTheme(row?.board_theme ?? null) };
    return c.json(body);
  })

  // 產生或重新產生看板連結，舊連結立即失效
  .post('/events/:id/board', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const token = b64urlEncode(randomBytes(24));
    const theme = await c.env.DB.prepare('UPDATE events SET board_token = ? WHERE id = ? RETURNING board_theme').bind(token, r.event.id).first<string | null>('board_theme');
    await audit(c, 'board_link_reset', eventLabel(r.event));
    const body: BoardLink = { token, theme: storedBoardTheme(theme ?? null) };
    return c.json(body);
  })

  // 看板外觀；存檔後 board_rev +1，開著的看板下次輪詢就會套用
  .put('/events/:id/board/theme', requireAuth, requireUser(), async c => {
    const r = await loadEventFor(c, c.req.param('id'));
    if (!r.ok) return r.response;
    const p = parseBoardTheme(await c.req.json().catch(() => null));
    if (!p.ok) return apiError(c, 400, 'bad_request', p.message);
    await c.env.DB.prepare('UPDATE events SET board_theme = ?, board_rev = board_rev + 1 WHERE id = ?').bind(JSON.stringify(p.theme), r.event.id).run();
    await audit(c, 'board_theme_update', eventLabel(r.event));
    return c.json(p.theme);
  })

  // 公開的唯讀資料：只有獎項、得獎人姓名、部門與看板外觀，不含工號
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
      `SELECT s.id AS stationId, s.name AS stationName, p.no, p.name, e.name AS winnerName, e.dept AS winnerDept, x.scanned_at AS at
         FROM stations s
         JOIN prizes p ON p.station_id = s.id
         LEFT JOIN scans x ON x.station_id = p.station_id AND x.prize_no = p.no AND x.rehearsal = ? AND x.voided_at IS NULL
         LEFT JOIN employees e ON e.emp_no = x.emp_no
        WHERE s.event_id = ? AND s.kind = 'gift' AND s.gift_mode = 'prize'
        ORDER BY s.sort_order, s.rowid, p.no`,
    ).bind(rehearsal ? 1 : 0, ev.id).all<{
      stationId: string; stationName: string; no: number; name: string; winnerName: string | null; winnerDept: string | null; at: number | null;
    }>();
    const stations: BoardStation[] = [];
    for (const x of results) {
      let st = stations.at(-1);
      if (st?.id !== x.stationId) stations.push((st = { id: x.stationId, name: x.stationName, prizes: [] }));
      st.prizes.push({ no: x.no, name: x.name, winnerName: x.winnerName, winnerDept: x.winnerDept, at: x.at });
    }
    const body: BoardData = { event: { name: ev.name }, rehearsal, stations, theme: storedBoardTheme(row.board_theme) };
    return c.json(body);
  });
