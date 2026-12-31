import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { Scope, StationKind } from '../../src/shared/event';
import type { Role } from '../../src/shared/types';
import { COOKIE_NAME, signSession } from '../../src/worker/auth';
import { hashSecret, newId, newSalt } from '../../src/worker/crypto';
import type { Bindings } from '../../src/worker/env';
import worker from '../../src/worker/index';
import { serializeScope } from '../../src/worker/scope';
import { desktop, isPorted } from './desktop';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../migrations');

type Row = Record<string, unknown>;

function toParam(v: unknown): SQLInputValue {
  if (v === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v as SQLInputValue;
}

class ShimD1 {
  private readonly db: DatabaseSync;
  private readonly totalChanges: StatementSync;
  private readonly lastWrite: StatementSync;

  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    // 單機版另外開一條連線讀寫同一個檔案
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA foreign_keys = ON');
    for (const f of readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).sort()) {
      this.db.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
    }
    this.totalChanges = this.db.prepare('SELECT total_changes() AS n');
    this.lastWrite = this.db.prepare('SELECT changes() AS n, last_insert_rowid() AS id');
  }

  execute(sql: string, params: SQLInputValue[], arrays: boolean) {
    try {
      const stmt = this.db.prepare(sql);
      stmt.setReturnArrays(arrays);
      const before = this.totalChanges.get()!.n as number;
      const results = stmt.all(...params) as unknown[];
      const written = (this.totalChanges.get()!.n as number) - before;
      const last = this.lastWrite.get()!;
      return {
        results: arrays ? results : results.map(r => ({ ...(r as Row) })),
        columns: stmt.columns().map(c => c.name),
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: written,
          last_row_id: last.id as number,
          changed_db: written > 0,
          changes: written,
        },
      };
    } catch (e) {
      throw new Error(`D1_ERROR: ${(e as Error).message}`, { cause: e });
    }
  }

  prepare(sql: string) {
    return new ShimStatement(this, sql, []);
  }

  async batch(stmts: ShimStatement[]) {
    this.db.exec('BEGIN');
    try {
      const out = stmts.map(s => s.result());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  async exec(sql: string) {
    this.db.exec(sql);
    return { count: sql.split(';').filter(s => s.trim()).length, duration: 0 };
  }
}

class ShimStatement {
  constructor(private readonly d1: ShimD1, private readonly sql: string, private readonly params: SQLInputValue[]) {}

  bind(...values: unknown[]) {
    return new ShimStatement(this.d1, this.sql, values.map(toParam));
  }

  result(): D1Result<Row> {
    const { results, meta } = this.d1.execute(this.sql, this.params, false);
    return { success: true, results: results as Row[], meta };
  }

  async all() {
    return this.result();
  }

  async run() {
    return this.result();
  }

  async first(col?: string) {
    const row = this.result().results[0];
    if (!row) return null;
    if (col === undefined) return row;
    if (!(col in row)) throw new Error('D1_ERROR: Column not found');
    return row[col];
  }

  async raw(opts?: { columnNames?: boolean }) {
    const { results, columns } = this.d1.execute(this.sql, this.params, true);
    return opts?.columnNames ? [columns, ...results] : results;
  }
}

/** 單機版測試時，每個測試環境的資料庫檔案 */
const files = new WeakMap<Bindings, string>();
/** 登入 cookie 對應的後台使用者或報到帳號 */
const actors = new Map<string, { t: 'u' | 's'; id: string }>();

/**
 * 報到帳號的刷卡測試也送到 Rust，檢查同一套規則（正式執行檔沒有這些路徑）。
 * 單機版的人什麼都能做。測試裡沒登入、報到帳號、承辦人碰不到的資料，照舊打 Worker 檢查權限
 */
function desktopActor(method: string, path: string, file: string, cookie = ''): string | null {
  // 看板不用登入
  if (path.startsWith('/api/board/')) return 'public';
  const actor = actors.get(cookie);
  if (!actor) return null;
  const { t, id } = actor;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (t === 's') return path.startsWith('/api/checkin/') && db.prepare('SELECT 1 FROM staff_accounts WHERE id = ? AND disabled = 0').get(id) ? id : null;
    if (path.startsWith('/api/checkin/')) return null;
    if (db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'admin'").get(id)) return id;
    const eventId = /^\/api\/events\/([^/?]+)/.exec(path)?.[1] ?? /[?&]eventId=([^&]+)/.exec(path)?.[1];
    if (eventId) return db.prepare('SELECT 1 FROM events WHERE id = ? AND owner_id <> ?').get(eventId, id) ? null : id;
    return (method === 'POST' && path === '/api/events') || path === '/api/scope-options' ? id : null;
  } finally {
    db.close();
  }
}

export function makeEnv(): Bindings {
  const path = desktop ? join(desktop.dir, `${newId()}.db`) : undefined;
  const env: Bindings = { DB: new ShimD1(path) as unknown as D1Database, SESSION_SECRET: 'test-session-secret', PEPPER: 'test-pepper' };
  if (path) files.set(env, path);
  return env;
}

export async function cookieFor(env: Bindings, p: { t: 'u' | 's'; id: string; ver?: number; exp?: number }): Promise<string> {
  const token = await signSession(env.SESSION_SECRET, { t: p.t, id: p.id, ver: p.ver ?? 0, exp: p.exp ?? Date.now() + 3600_000 });
  const cookie = `${COOKIE_NAME}=${token}`;
  if (!p.ver) actors.set(cookie, p);
  return cookie;
}

export interface CallResult<T> {
  status: number;
  json: T;
  headers: Headers;
}

const waitUntils: Promise<unknown>[] = [];

export async function call<T = any>(
  env: Bindings,
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
): Promise<CallResult<T>> {
  const write = method !== 'GET' && method !== 'HEAD';
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  if (write) headers['Content-Type'] = 'application/json';
  if (opts.cookie) headers.Cookie = opts.cookie;
  const body = write ? JSON.stringify(opts.body ?? {}) : undefined;
  const file = files.get(env);
  const actor = desktop && file && isPorted(method, path) ? desktopActor(method, path, file, opts.cookie) : null;
  if (desktop && file && actor) {
    const test = { 'X-Test-Db': file, 'X-Test-Actor': actor, 'X-Test-Now': String(Date.now()) };
    const res = await fetch(desktop.url + path, { method, headers: { ...headers, ...test }, body });
    const hub = env.BOARD_HUB;
    if (hub) for (const id of res.headers.get('X-Test-Notified')?.split(', ') ?? []) await hub.get(hub.idFromName(id)).changed();
    return toResult(res);
  }
  const req = new Request(`http://localhost${path}`, { method, headers, body });
  const ctx = { waitUntil: (p: Promise<unknown>) => { waitUntils.push(p); }, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const res = await worker.fetch(req, env, ctx);
  await Promise.all(waitUntils.splice(0));
  return toResult(res);
}

async function toResult<T>(res: Response): Promise<CallResult<T>> {
  // 圖片等非 JSON 回應不解析，json 是 null
  const text = res.headers.get('Content-Type')?.startsWith('image/') ? '' : await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
}

export async function seedUser(
  env: Bindings,
  o: { username?: string; name?: string; role?: Role; password?: string; disabled?: boolean } = {},
) {
  const id = newId();
  const username = o.username ?? `user-${id.slice(0, 8)}`;
  const password = o.password ?? 'test-password';
  const salt = newSalt();
  await env.DB.prepare(
    'INSERT INTO users (id, username, name, role, pwd_salt, pwd_hash, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, username, o.name ?? username, o.role ?? 'organizer', salt, await hashSecret(env.PEPPER, salt, password), o.disabled ? 1 : 0, Date.now()).run();
  return { id, username, password, cookie: await cookieFor(env, { t: 'u', id }) };
}

export interface SeedStation {
  name: string;
  kind: StationKind;
  requireCheckin?: boolean;
}

export const DEFAULT_STATIONS: SeedStation[] = [
  { name: '入場報到', kind: 'checkin' },
  { name: '領取禮品', kind: 'gift', requireCheckin: true },
];

export async function seedEvent(
  env: Bindings,
  o: {
    ownerId: string;
    name?: string;
    code?: string;
    startAt?: number;
    endAt?: number;
    rehearsal?: boolean;
    scope?: Scope;
    members?: string[];
    adhoc?: string[];
    stations?: SeedStation[];
  },
) {
  const id = newId();
  const now = Date.now();
  const code = o.code ?? `E${id.replace(/-/g, '').slice(0, 7).toUpperCase()}`;
  const { scope_type, scope_values } = serializeScope(o.scope ?? { type: 'all' });
  const stations = (o.stations ?? DEFAULT_STATIONS).map((s, i) => ({ ...s, id: newId(), sortOrder: i }));
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO events (id, name, code, owner_id, start_at, end_at, rehearsal, scope_type, scope_values, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, o.name ?? `活動 ${code}`, code, o.ownerId, o.startAt ?? now - 3600_000, o.endAt ?? now + 3600_000, o.rehearsal ? 1 : 0, scope_type, scope_values, now),
    ...(o.members ?? []).map(empNo => env.DB.prepare('INSERT INTO event_members (event_id, emp_no) VALUES (?, ?)').bind(id, empNo)),
    ...(o.adhoc ?? []).map(empNo => env.DB.prepare('INSERT INTO event_adhoc_members (event_id, emp_no) VALUES (?, ?)').bind(id, empNo)),
    ...stations.map(s =>
      env.DB.prepare('INSERT INTO stations (id, event_id, name, kind, require_checkin, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(s.id, id, s.name, s.kind, s.requireCheckin ? 1 : 0, s.sortOrder),
    ),
  ]);
  return { id, code, stationIds: stations.map(s => s.id) };
}

export async function seedEmployees(
  env: Bindings,
  rows: Array<{ empNo: string; name?: string; dept?: string; plant?: string; active?: boolean }>,
) {
  if (!rows.length) return;
  await env.DB.batch(rows.map(r =>
    env.DB.prepare('INSERT INTO employees (emp_no, name, dept, plant, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(r.empNo, r.name ?? `員工${r.empNo}`, r.dept ?? '資訊室', r.plant ?? '台中廠', r.active === false ? 0 : 1, Date.now()),
  ));
}

export async function seedStaff(
  env: Bindings,
  o: { eventId: string; account: string; holder?: string; empNo?: string; pin?: string; disabled?: boolean },
) {
  const id = newId();
  const account = o.account.toUpperCase();
  const pin = o.pin ?? '123456';
  const salt = newSalt();
  await env.DB.prepare(
    'INSERT INTO staff_accounts (id, event_id, account, holder, emp_no, pin_salt, pin_hash, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, o.eventId, account, o.holder ?? '', o.empNo ?? null, salt, await hashSecret(env.PEPPER, salt, pin), o.disabled ? 1 : 0, Date.now()).run();
  return { id, account, pin, cookie: await cookieFor(env, { t: 's', id }) };
}

export async function seedScan(
  env: Bindings,
  o: {
    eventId: string; stationId: string; empNo: string; rehearsal?: boolean; voided?: boolean; manual?: boolean;
    byAccount?: string; byHolder?: string; byUserId?: string; scannedAt?: number;
    voidedAt?: number; voidedBy?: string; voidedByHolder?: string; voidedByUserId?: string;
  },
) {
  const id = newId();
  const at = o.scannedAt ?? Date.now();
  const voidedAt = o.voidedAt ?? (o.voided ? at : null);
  await env.DB.prepare(
    `INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, by_user_id, device, manual,
                        voided_at, voided_by, voided_by_holder, voided_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'desktop', ?, ?, ?, ?, ?)`,
  ).bind(id, o.eventId, o.stationId, o.empNo, o.rehearsal ? 1 : 0, at, o.byAccount ?? 'TEST-01', o.byHolder ?? '', o.byUserId ?? null, o.manual ? 1 : 0,
    voidedAt, voidedAt === null ? null : (o.voidedBy ?? o.byAccount ?? 'TEST-01'), o.voidedByHolder ?? '', o.voidedByUserId ?? null).run();
  return id;
}
