import type { BoardPrize } from '../../../shared/board';

export type Claim = BoardPrize & { stationName: string; draw: boolean; key: string };
export type Winner = Claim & { winnerName: string };

/** 看板記得的得獎狀況；伺服器沒有存得獎人是何時填的，先後順序由看板依出現的順序記住 */
export interface WinnerLog {
  /** 目前的得獎人，最新的在最前面 */
  winners: Winner[];
  /** 這份資料才出現、要播恭喜畫面的得獎人，最新的在最前面 */
  fresh: Winner[];
  /** 看過的領獎紀錄；現場抽的演練紀錄會在正式開始後消失、轉成正式又出現，不算新得獎 */
  claims: ReadonlySet<string>;
}

const claimId = (x: Winner) => `${x.key}:${x.at}`;
const sameWinner = (a: Winner, b: Winner) => a.key === b.key && a.winnerName === b.winnerName;
/** 待領獎的沒有時間，當成比已領的新 */
const time = (x: Winner) => x.at ?? Number.MAX_SAFE_INTEGER;

/**
 * 收到新的看板資料時更新得獎狀況。同一項的得獎人從沒有變成有、或換成另一個人，就播一次；領獎不播。
 * prev 是 null（剛打開）或 catchUp（斷線後補上的資料）時只記下來，不補播。
 */
export function trackWinners(prev: WinnerLog | null, prizes: Claim[], catchUp = false): WinnerLog {
  const now = prizes.filter((x): x is Winner => x.winnerName !== null);
  const known = (prev?.winners ?? []).flatMap(p => now.find(x => sameWinner(x, p)) ?? []);
  const added = now.filter(x => !known.includes(x)).sort((a, b) => time(b) - time(a));
  return {
    winners: [...added, ...known],
    fresh: !prev || catchUp ? [] : added.filter(x => !(x.draw && prev.claims.has(claimId(x)))),
    claims: new Set([...(prev?.claims ?? []), ...now.filter(x => x.at !== null).map(claimId)]),
  };
}

/** 待播的恭喜畫面：拿掉已經不是得獎人的，再接上這次新出現的，先得獎的先播 */
export const nextQueue = (queue: Winner[], log: WinnerLog): Winner[] =>
  [...queue.filter(q => log.winners.some(w => sameWinner(w, q))), ...[...log.fresh].reverse()];
