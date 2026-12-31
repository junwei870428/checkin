import type { RegisterWinnerResult } from '../shared/events-admin';
import { ApiError } from './apiError';

/** dup：這個人已經得過獎。full：獎項額滿 */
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
