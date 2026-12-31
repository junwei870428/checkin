import { SCAN_REASON_TEXT, type ScanResponse } from '../shared/checkin';
import type { RegisterWinnerResult } from '../shared/events-admin';
import { ApiError } from './apiError';

/** dup：這個人已經得過獎，或登記了但沒記成已領獎。full：獎項額滿 */
export type RegisterKind = 'ok' | 'dup' | 'full' | 'error';

export interface RegisterMessage {
  kind: RegisterKind;
  title: string;
  /** 大字顯示的得獎人 */
  person: string | null;
  detail: string;
}

export function registeredMessage(r: RegisterWinnerResult): RegisterMessage {
  const e = r.employee;
  return {
    kind: r.already ? 'dup' : 'ok',
    title: r.already ? `已經登記在「${r.prize.name}」，不用再登記` : `已登記「${r.prize.name}」`,
    person: e.name,
    detail: `${e.dept}｜${e.plant}｜${e.empNo}｜第 ${r.prize.no} 項`,
  };
}

/** 當場發獎：得獎已經登記，但沒有記成已領獎 */
export const notClaimedMessage = (r: RegisterWinnerResult, why: string): RegisterMessage =>
  ({ ...registeredMessage(r), kind: 'dup', title: `已登記「${r.prize.name}」，但還沒記成已領獎`, detail: why });

/** 當場發獎：登記後接著領獎的結果 */
export function claimedMessage(r: RegisterWinnerResult, s: ScanResponse): RegisterMessage {
  if (s.rehearsal || s.reason === 'not_started') return notClaimedMessage(r, '活動還沒正式開始。請回活動頁按「提早開放」，再掃一次');
  if (s.status === 'error') return notClaimedMessage(r, SCAN_REASON_TEXT[s.reason]);
  return { ...registeredMessage(r), title: s.status === 'dup' ? `已經登記並領走「${r.prize.name}」，不用再掃` : `已登記並領獎「${r.prize.name}」`, kind: s.status };
}

const TITLE: Record<string, [RegisterKind, string]> = {
  prize_full: ['full', '名額已滿，沒有登記'],
  already_won: ['dup', '已經得過獎，沒有登記'],
  not_found: ['error', '查無工號，沒有登記'],
  network: ['error', '連線失敗，請再掃一次'],
};

export function failedMessage(e: unknown): RegisterMessage {
  const known = e instanceof ApiError ? TITLE[e.code] : undefined;
  return {
    kind: known?.[0] ?? 'error',
    title: known?.[1] ?? '沒有登記',
    person: null,
    detail: e instanceof ApiError ? e.message : '系統發生錯誤，請再掃一次',
  };
}
