import type { PrizeInput, PrizeRow, PutPrizesBody } from '../shared/events-admin';
import { ApiError } from './apiError';

const MAX_TRIES = 5;

/** 畫面上的清單換成存檔用的內容。現場抽的關卡，畫面上的得獎人來自領取紀錄，不算清單內容 */
export const toInputs = (rows: PrizeRow[], draw: boolean): PrizeInput[] =>
  rows.map(p => ({ no: p.no, name: p.name, winner: draw ? null : p.winner }));

const same = (a?: PrizeInput, b?: PrizeInput) => a?.no === b?.no && a?.name === b?.name && a?.winner === b?.winner;

/**
 * 把使用者改過的地方套到別人剛存好的清單上（用編號認獎項）。
 * base 是使用者載入時的清單，mine 是他要存的，latest 是資料庫現在的。
 * 兩個人改到同一項時，prizes 保留使用者的內容，conflicts 說明別人改了什麼，要等他決定才能存。
 * others：latest 裡有不是這個使用者改的內容。
 */
export function mergePrizes(
  base: PrizeInput[], mine: PrizeInput[], latest: PrizeRow[], draw: boolean,
): { prizes: PrizeInput[]; conflicts: string[]; others: boolean } {
  const byNo = (xs: PrizeInput[]) => new Map(xs.map(p => [p.no, p]));
  const [was, my, their] = [byNo(base), byNo(mine), byNo(toInputs(latest, draw))];
  const rows = new Map(latest.map(p => [p.no, p]));
  const person = (p: PrizeInput) => {
    const name = rows.get(p.no)?.winner === p.winner ? rows.get(p.no)?.winnerName : null;
    return name ? `${name}（${p.winner}）` : p.winner;
  };
  const describe = (p: PrizeInput) => (draw ? `「${p.name}」` : `「${p.name}」，${p.winner ? `得獎人 ${person(p)}` : '還沒有得獎人'}`);
  /** 這個編號不見了：多了一項同名的，就是改了編號 */
  const gone = (w: PrizeInput, now: Map<number, PrizeInput>) => {
    const to = [...now.values()].find(p => p.name === w.name && !was.has(p.no));
    return to ? `改成第 ${to.no} 項${describe(to)}` : '刪除了這一項';
  };

  const prizes: PrizeInput[] = [];
  const conflicts: string[] = [];
  const added: PrizeInput[] = [];
  let others = false;
  for (const no of [...new Set([...was.keys(), ...my.keys(), ...their.keys()])].sort((a, b) => a - b)) {
    const [w, m, t] = [was.get(no), my.get(no), their.get(no)];
    if (!same(t, w) && !same(t, m)) others = true;
    // 只有我改過的欄位用我的，其他欄位用最新的
    const want = m && w && t ? { no, name: m.name === w.name ? t.name : m.name, winner: m.winner === w.winner ? t.winner : m.winner } : m;
    if (same(m, w) || same(want, t)) {
      if (t) prizes.push(t);
      continue;
    }
    if (!w && m && t) {
      prizes.push(t);
      added.push(m);
      continue;
    }
    const row = rows.get(no);
    if (t && row?.claimedAt != null && want?.winner !== t.winner) {
      prizes.push({ ...t, name: want?.name ?? t.name });
      conflicts.push(`第 ${no} 項「${t.name}」已經被${person(row)}領走，不能刪除或更換得獎人，畫面已換回他的資料`
        + `${want && want.name !== t.name ? `，名稱保留你改的「${want.name}」` : ''}。`
        + `${want?.winner ? `你填的 ${want.winner} 沒有存。` : ''}要更換請先到「名單與報表」撤銷領獎紀錄。`);
      continue;
    }
    if (want) prizes.push(want);
    if (same(t, w)) continue;
    conflicts.push(`第 ${no} 項：別人剛${t ? `改成${describe(t)}` : gone(w!, their)}。你的畫面上${want ? `是${describe(want)}` : `已經${gone(w!, my)}`}。`);
  }
  // 兩個人各自新增了同一個編號：兩項都留著，自己的往後排
  let last = prizes.at(-1)?.no ?? 0;
  for (const p of added) {
    prizes.push({ ...p, no: ++last });
    conflicts.push(`第 ${p.no} 項：別人剛新增了${describe(their.get(p.no)!)}。你新增的「${p.name}」改排到第 ${last} 項。`);
  }
  return { prizes, conflicts, others };
}

export interface PrizeApi {
  get: () => Promise<PrizeRow[]>;
  put: (body: PutPrizesBody) => Promise<unknown>;
}

export interface SaveResult {
  /** 跟別人剛存的內容撞到同一項時的說明，有的話就還沒存 */
  conflicts: string[];
  /** 畫面上還有要存的內容，等使用者決定照自己的還是用別人的 */
  undecided: boolean;
  /** 別人剛存的內容也一起保留了 */
  merged: boolean;
}

/**
 * 存檔。清單剛被別人改過時，抓最新的清單、套上自己改的再存一次；兩個人改到同一項才停下來，回傳 conflicts 讓使用者決定。
 * onMerged：畫面要換成套好的清單，之後不管成功或失敗都以它為準。
 */
export async function savePrizes(
  api: PrizeApi, saved: PrizeRow[], mine: PrizeInput[], draw: boolean, onMerged: (latest: PrizeRow[], prizes: PrizeInput[]) => void,
): Promise<SaveResult> {
  let base = toInputs(saved, draw);
  let prizes = mine;
  let merged = false;
  for (let tries = 1; ; tries++) {
    try {
      await api.put({ prizes, base });
      return { conflicts: [], undecided: false, merged };
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.code !== 'stale') throw merged ? new ApiError(e.status, e.code, `別人剛改過獎項清單，最新的內容已經帶進畫面。${e.message}`) : e;
      if (tries === MAX_TRIES) throw e;
    }
    const latest = await api.get();
    const r = mergePrizes(base, prizes, latest, draw);
    onMerged(latest, r.prizes);
    base = toInputs(latest, draw);
    prizes = r.prizes;
    merged ||= r.others;
    if (r.conflicts.length) return { conflicts: r.conflicts, undecided: JSON.stringify(prizes) !== JSON.stringify(base), merged };
  }
}
