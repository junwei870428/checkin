import { useCallback, useEffect, useState } from 'react';
import { staffLabel, type CheckinPerson, type CheckinStation, type ScanReason, type ScanResponse } from '../../../shared/checkin';
import type { EventPhase } from '../../../shared/event';
import { fmtDate, fmtTime } from '../../format';

export type ScanStatus = ScanResponse['status'] | 'queued';

export interface ScanRecord {
  id: string;
  status: ScanStatus;
  title: string;
  detail: string | null;
  employee: CheckinPerson | null;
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
}

const REASON_TITLE: Record<ScanReason, string> = {
  ended: '活動已結束',
  not_started: '活動尚未開始',
  not_found: '查無此工號',
  inactive: '此工號已停用',
  out_of_scope: '不在本活動名單',
  need_checkin: '尚未完成入場報到',
};

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function recordFromResponse(
  res: ScanResponse,
  attempt: ScanAttempt,
  station: CheckinStation,
  stations: CheckinStation[],
): ScanRecord {
  const base = { ...attempt, id: newId(), at: Date.now(), rehearsal: res.rehearsal, employee: res.employee, scanId: null, voided: false };
  switch (res.status) {
    case 'ok':
      return { ...base, status: 'ok', title: `${station.name}完成`, detail: null, scanId: res.scan.id };
    case 'dup':
      return { ...base, status: 'dup', title: `此人已${station.name}`, detail: `${fmtDate(res.previous.scannedAt)} ${fmtTime(res.previous.scannedAt).slice(0, 5)}
由 ${staffLabel(res.previous.byAccount, res.previous.byHolder)} 處理` };
    case 'error': {
      let detail: string | null = null;
      if (res.reason === 'not_found') detail = `讀到的內容：${attempt.code}`;
      if (res.reason === 'need_checkin') {
        const checkin = stations.find(s => s.kind === 'checkin');
        if (checkin) detail = `請先到「${checkin.name}」報到`;
      }
      return { ...base, status: 'error', title: REASON_TITLE[res.reason], detail };
    }
  }
}

export function recordFromError(message: string, attempt: ScanAttempt): ScanRecord {
  return { ...attempt, id: newId(), at: Date.now(), status: 'error', title: message, detail: null, employee: null, rehearsal: false, scanId: null, voided: false };
}

export function phaseAfterScan(res: ScanResponse): EventPhase {
  if (res.reason === 'not_started') return 'not_started';
  return res.rehearsal ? 'rehearsal' : 'live';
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
