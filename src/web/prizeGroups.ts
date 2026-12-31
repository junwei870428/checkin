import { MAX_PRIZES, type PrizeRow } from '../shared/events-admin';

/** 編輯中的一個名額。一列是一個名額，名稱相同的列是同一個獎項 */
export interface PrizeSlot {
  no: string;
  name: string;
  winner: string;
  saved: PrizeRow | null;
}

export interface PrizeGroup {
  name: string;
  quota: number;
  assigned: number;
  claimed: number;
}

/** 依第一次出現的順序列出獎項，還沒填名稱的列不算 */
export function prizeGroups(slots: PrizeSlot[]): PrizeGroup[] {
  const groups = new Map<string, PrizeGroup>();
  for (const s of slots) {
    const name = s.name.trim();
    if (!name) continue;
    const g = groups.get(name) ?? { name, quota: 0, assigned: 0, claimed: 0 };
    g.quota++;
    if (s.winner.trim()) g.assigned++;
    if (s.saved?.claimedAt != null) g.claimed++;
    groups.set(name, g);
  }
  return [...groups.values()];
}

/**
 * 把獎項的名額改成 quota，沒有這個獎項就新增。增加的名額接在最大編號後面，減少時從編號最大的空位開始刪。
 * 不能改時回傳原因。
 */
export function setQuota<T extends PrizeSlot>(slots: T[], name: string, quota: number, blank: (no: number) => T): T[] | string {
  const mine = slots.filter(s => s.name.trim() === name);
  const assigned = mine.filter(s => s.winner.trim()).length;
  if (!Number.isSafeInteger(quota) || quota < 1) return '名額要是 1 以上的整數';
  if (quota < assigned) return `已經登記 ${assigned} 人，名額不能少於 ${assigned}`;
  const more = quota - mine.length;
  if (slots.length + more > MAX_PRIZES) return `所有獎項的名額加起來最多 ${MAX_PRIZES} 個`;
  if (more >= 0) {
    const last = slots.reduce((m, s) => Math.max(m, Number(s.no) || 0), 0);
    return [...slots, ...Array.from({ length: more }, (_, i) => blank(last + 1 + i))];
  }
  const drop = new Set(mine.filter(s => !s.winner.trim()).sort((a, b) => Number(b.no) - Number(a.no)).slice(0, -more));
  return slots.filter(s => !drop.has(s));
}
