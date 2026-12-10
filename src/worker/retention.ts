import { RETAIN_MS } from '../shared/event';
import type { Bindings } from './env';

const BATCH = 1000;
const MAX_QUERIES = 40;

type Table = 'scans' | 'staff_accounts' | 'event_members' | 'event_adhoc_members' | 'prizes' | 'stations' | 'board_images' | 'events';

const deleteChildren = (t: Table) =>
  `DELETE FROM ${t} WHERE rowid IN (SELECT rowid FROM ${t} WHERE event_id IN (SELECT id FROM events WHERE end_at <= ?) LIMIT ?)`;

const STEPS: Array<[Table, string]> = [
  ['scans', deleteChildren('scans')],
  ['staff_accounts', deleteChildren('staff_accounts')],
  ['event_members', deleteChildren('event_members')],
  ['event_adhoc_members', deleteChildren('event_adhoc_members')],
  ['prizes', deleteChildren('prizes')],
  ['stations', deleteChildren('stations')],
  ['board_images', deleteChildren('board_images')],
  ['events', 'DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE end_at <= ? LIMIT ?)'],
];

export interface RetentionResult {
  deleted: Record<Table, number>;
  queries: number;
  done: boolean;
}

export async function runRetention(env: Bindings, now: number): Promise<RetentionResult> {
  const cutoff = now - RETAIN_MS;
  const res: RetentionResult = {
    deleted: { scans: 0, staff_accounts: 0, event_members: 0, event_adhoc_members: 0, prizes: 0, stations: 0, board_images: 0, events: 0 },
    queries: 0,
    done: true,
  };
  for (const [table, sql] of STEPS) {
    let changes = BATCH;
    while (changes === BATCH && res.queries < MAX_QUERIES) {
      changes = (await env.DB.prepare(sql).bind(cutoff, BATCH).run()).meta.changes;
      res.queries++;
      res.deleted[table] += changes;
    }
    if (changes === BATCH) {
      res.done = false;
      break;
    }
  }
  console.log(`retention ${JSON.stringify(res)}`);
  return res;
}
