import { describe, expect, it } from 'vitest';
import { MAX_PRIZES } from '../src/shared/events-admin';
import { prizeGroups, setQuota, type PrizeSlot } from '../src/web/prizeGroups';

const slot = (no: number, name: string, winner = '', claimedAt: number | null = null): PrizeSlot =>
  ({ no: String(no), name, winner, saved: claimedAt === null ? null : { no, name, winner, winnerName: null, winnerDept: null, claimedAt } });
const set = (slots: PrizeSlot[], name: string, quota: number) => setQuota(slots, name, quota, no => slot(no, name));
const short = (r: PrizeSlot[] | string) => (typeof r === 'string' ? r : r.map(s => `${s.no}${s.name}${s.winner}`));

const slots = [slot(1, '頭獎'), slot(2, '二獎', 'A'), slot(3, '二獎'), slot(4, '二獎', 'B', 1), slot(5, '二獎'), slot(6, '三獎')];

describe('prizeGroups', () => {
  it('同名的列合成一個獎項，算出名額、已登記與已領', () => {
    expect(prizeGroups([...slots, slot(7, ' 頭獎 '), slot(8, '')])).toEqual([
      { name: '頭獎', quota: 2, assigned: 0, claimed: 0 },
      { name: '二獎', quota: 4, assigned: 2, claimed: 1 },
      { name: '三獎', quota: 1, assigned: 0, claimed: 0 },
    ]);
  });
});

describe('setQuota', () => {
  it('增加的名額接在最大編號後面', () => {
    expect(short(set(slots, '頭獎', 3))).toEqual([...short(slots) as string[], '7頭獎', '8頭獎']);
  });

  it('沒有這個獎項就新增', () => {
    expect(short(set([], '特獎', 2))).toEqual(['1特獎', '2特獎']);
  });

  it('減少時從編號最大的空位開始刪，保留已登記的人', () => {
    expect(short(set(slots, '二獎', 3))).toEqual(['1頭獎', '2二獎A', '3二獎', '4二獎B', '6三獎']);
    expect(short(set(slots, '二獎', 2))).toEqual(['1頭獎', '2二獎A', '4二獎B', '6三獎']);
  });

  it('名額不能少於已登記的人數，也不能是 0、小數或超過總上限', () => {
    expect(set(slots, '二獎', 1)).toBe('已經登記 2 人，名額不能少於 2');
    expect(set(slots, '頭獎', 0)).toBe('名額要是 1 以上的整數');
    expect(set(slots, '頭獎', 1.5)).toBe('名額要是 1 以上的整數');
    expect(set(slots, '頭獎', MAX_PRIZES - 4)).toBe('所有獎項的名額加起來最多 500 個');
    expect(set(slots, '頭獎', MAX_PRIZES - 5)).toHaveLength(MAX_PRIZES);
  });
});
