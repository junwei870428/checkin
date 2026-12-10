import { useCallback, useEffect, useState } from 'react';
import { prizeLabel, prizeLines, SCAN_REASON_TEXT, staffLabel, type CheckinPerson, type CheckinStation, type ScanResponse } from '../../../shared/checkin';
import type { EventPhase } from '../../../shared/event';
import { fmtDateTime } from '../../format';

export type ScanStatus = ScanResponse['status'] | 'queued';

export interface ScanRecord {
  id: string;
  status: ScanStatus;
  title: string;
  detail: string | null;
  employee: CheckinPerson | null;
  /** 領到的獎項，例如「第 47 項：保溫瓶」 */
  prize?: string | null;
  /** 結果畫面大字顯示的獎項，一行一個元素 */
  prizeLines?: string[] | null;
  code: string;
  at: number;
  manual: boolean;
  rehearsal: boolean;
  scanId: string | null;
  clientId?: string;
  voided: boolean;
}

export interface ScanAttempt {
  code: string;
  manual: boolean;
  /** 現場抽的獎項關卡輸入的扭蛋編號 */
  prizeNo?: number;
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function recordFromResponse(
  res: ScanResponse,
  attempt: ScanAttempt,
  station: CheckinStation,
  stations: CheckinStation[],
): ScanRecord {
  const prize = res.prize ? prizeLabel(res.prize) : null;
  const base = {
    code: attempt.code, manual: attempt.manual, id: newId(), at: Date.now(), rehearsal: res.rehearsal, employee: res.employee, prize,
    prizeLines: res.prize ? prizeLines(res.prize) : null, scanId: null, voided: false,
  };
  switch (res.status) {
    case 'ok':
      return { ...base, status: 'ok', title: `${station.name}完成`, detail: null, scanId: res.scan.id };
    case 'dup':
      return { ...base, status: 'dup', title: `此人已${station.name}`, detail: `${fmtDateTime(res.previous.scannedAt)}
由 ${staffLabel(res.previous.byAccount, res.previous.byHolder)} 處理` };
    case 'error': {
      let detail: string | null = null;
      if (res.reason === 'not_found') detail = `讀到的內容：${attempt.code}`;
      if (res.reason === 'no_such_prize') detail = `輸入的編號：${attempt.prizeNo ?? ''}，請確認扭蛋編號`;
      if (res.reason === 'prize_taken') detail = '請確認扭蛋編號；輸錯的紀錄請撤銷後重刷';
      if (res.reason === 'already_won') detail = '一人最多得一項';
      if (res.reason === 'need_checkin') {
        const checkin = stations.find(s => s.kind === 'checkin');
        if (checkin) detail = `請先到「${checkin.name}」報到`;
      }
      return { ...base, status: 'error', title: SCAN_REASON_TEXT[res.reason], detail };
    }
  }
}

export function recordFromError(message: string, attempt: ScanAttempt): ScanRecord {
  return { ...attempt, id: newId(), at: Date.now(), status: 'error', title: message, detail: null, employee: null, rehearsal: false, scanId: null, voided: false };
}

export function phaseAfterScan(res: ScanResponse, prev: EventPhase, endAt: number): EventPhase {
  if (res.reason === 'not_started' || res.reason === 'ended') return res.reason;
  if (res.rehearsal) return 'rehearsal';
  return prev === 'ended' || (res.scan !== null && res.scan.scannedAt >= endAt) ? 'ended' : 'live';
}

const RECENT_LIMIT = 12;
const recentKey = (stationId: string) => `checkin.recent.${stationId}`;

function loadRecent(stationId: string): ScanRecord[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(recentKey(stationId)) ?? '[]');
    return Array.isArray(v) ? (v as ScanRecord[]).slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function useRecent(stationId: string) {
  const [list, setList] = useState(() => loadRecent(stationId));
  useEffect(() => {
    try {
      sessionStorage.setItem(recentKey(stationId), JSON.stringify(list));
    } catch {
    }
  }, [stationId, list]);
  const add = useCallback((r: ScanRecord) => setList(l => [r, ...l].slice(0, RECENT_LIMIT)), []);
  const markVoided = useCallback(
    (scanId: string) => setList(l => l.map(r => (r.scanId === scanId ? { ...r, voided: true } : r))),
    [],
  );
  const update = useCallback(
    (clientId: string, patch: Partial<ScanRecord>) => setList(l => l.map(r => (r.clientId === clientId ? { ...r, ...patch } : r))),
    [],
  );
  return { list, add, markVoided, update };
}
