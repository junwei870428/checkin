import { Alert, AlertTitle } from '@mui/material';
import type { EventPhase } from '../../../shared/event';
import { fmtDT } from '../../format';

export const rehearsalWarning = (startAt: number, hint: string) =>
  `演練模式開著：現在刷的都不算正式報到，${fmtDT(startAt)} 之後才會正式計算。如果已經開放入場，${hint}`;

export function PhaseAlert({ phase, startAt, backend }: { phase: EventPhase; startAt: number; backend: boolean }) {
  if (phase === 'not_started') {
    return (
      <Alert severity="info" sx={{ mb: 2 }}>
        <AlertTitle>活動尚未開始</AlertTitle>
        活動於 {fmtDT(startAt)} 開始，在那之前掃描都會被拒絕。
      </Alert>
    );
  }
  if (phase === 'rehearsal') {
    return (
      <Alert severity="warning" sx={{ mb: 2 }}>
        {rehearsalWarning(startAt, backend ? '請回後台按「提早開放報到」' : '請通知活動承辦人')}
      </Alert>
    );
  }
  return null;
}
