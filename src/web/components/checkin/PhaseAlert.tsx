import { Alert, AlertTitle } from '@mui/material';
import type { PassedSnapshot } from '../../../shared/checkin';
import { endingSoon, STAFF_GRACE_HOURS, type EventPhase } from '../../../shared/event';
import { fmtDT, fmtHM } from '../../format';
import { useTick } from '../useTick';

export const rehearsalWarning = (startAt: number, hint: string) =>
  `演練模式開著：現在刷的都不算正式報到，${fmtDT(startAt)} 之後才會正式計算。如果已經開放入場，${hint}`;

export function PhaseAlert({ phase, event, now, backend }: { phase: EventPhase; event: PassedSnapshot['event']; now: () => number; backend: boolean }) {
  useTick();
  const { startAt } = event;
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
  if (phase === 'live' && endingSoon(event, now())) {
    return (
      <Alert severity="warning" sx={{ mb: 2 }}>
        活動將在 {fmtHM(event.endAt)} 結束，{backend ? '需要延長請回後台的「活動設定」修改結束時間' : '需要延長請找承辦人'}
      </Alert>
    );
  }
  if (phase === 'ended') {
    return backend ? (
      <Alert severity="info" sx={{ mb: 2 }}>活動已結束：現在是補登模式，紀錄的時間是補登當下的時間</Alert>
    ) : (
      <Alert severity="warning" sx={{ mb: 2 }}>
        <AlertTitle>活動已結束</AlertTitle>
        不能再刷新的紀錄。這台手機還沒上傳的離線紀錄，進入掃描畫面後會繼續上傳，結束後 {STAFF_GRACE_HOURS} 小時內都可以登入上傳；超過時間或要補登，請找活動承辦人。承辦人延長活動後，這個畫面約一分鐘內會自動恢復，不用重新登入。
      </Alert>
    );
  }
  return null;
}
