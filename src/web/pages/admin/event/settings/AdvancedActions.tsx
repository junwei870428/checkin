import { Button, Paper, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { eventPhase, STAFF_GRACE_HOURS, type EventDetail } from '../../../../../shared/event';
import type { PromoteResult } from '../../../../../shared/events-admin';
import { api, ApiError } from '../../../../api';
import { ConfirmDialog } from '../../../../components/ConfirmDialog';
import { useNotify } from '../../../../components/notify';
import { DESKTOP } from '../../../../desktop';

type Action = 'close' | 'promote' | 'clear' | 'delete';

export function AdvancedActions({ event, onClosed, reload }: {
  event: EventDetail;
  onClosed: () => void;
  reload: () => void;
}) {
  const notify = useNotify();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/events/${encodeURIComponent(event.id)}`;
  const phase = eventPhase(event, Date.now());
  const ended = phase === 'ended';

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : '操作失敗，請稍後再試', 'error');
    } finally {
      setBusy(false);
    }
  };

  const actions: Record<Action, () => Promise<void>> = {
    close: async () => {
      await api.post(`${path}/close`);
      notify('活動已結束', 'success');
      onClosed();
    },
    promote: async () => {
      const r = await api.post<PromoteResult>(`${path}/promote-rehearsal`);
      notify(`已把 ${r.promoted} 筆演練紀錄轉為正式${r.skipped ? `，${r.skipped} 筆已有正式紀錄或還沒正式入場，保留為演練` : ''}`, 'success');
      reload();
    },
    clear: async () => {
      const r = await api.post<{ deleted: number }>(`${path}/clear-rehearsal`);
      notify(`已清除 ${r.deleted} 筆演練紀錄，演練模式已關閉`, 'success');
      reload();
    },
    delete: async () => {
      await api.del(path);
      notify('已刪除活動', 'success');
      navigate('/admin/events', { replace: true });
    },
  };

  const row = (action: Action, label: string, hint: string, enabled = true) => (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
      <Button variant="outlined" color="error" disabled={busy || !enabled} onClick={() => setConfirm(action)} sx={{ flexShrink: 0 }}>{label}</Button>
      <Typography variant="body2" color="text.secondary">{hint}</Typography>
    </Stack>
  );

  return (
    <Paper variant="outlined" sx={{ p: 3, borderColor: 'error.main' }}>
      <Typography color="error" sx={{ fontWeight: 700, mb: 2 }}>進階操作</Typography>
      <Stack spacing={2}>
        {!ended && row('close', '立即結束活動', DESKTOP
          ? '把活動標示為已結束，之後的刷卡算補登。'
          : `關閉報到，報到人員不能再刷新的紀錄，${STAFF_GRACE_HOURS} 小時內還可以上傳離線紀錄。`)}
        {!ended && event.rehearsalScans > 0 && row(
          'promote',
          '演練紀錄轉為正式',
          phase === 'live'
            ? `把 ${event.rehearsalScans} 筆還沒撤銷的演練紀錄改成正式紀錄，計入人數與報表。提早入場時刷到演練紀錄可以用這個補救。`
            : `目前有 ${event.rehearsalScans} 筆演練紀錄。活動開始後，或按了「提早開放報到」之後才能轉為正式。`,
          phase === 'live',
        )}
        {row('clear', '清除演練紀錄', `刪除這場活動所有演練紀錄並關閉演練模式。名單${DESKTOP ? '' : '、帳號'}與正式紀錄會保留。`)}
        {row('delete', '刪除活動', `活動、名單${DESKTOP ? '' : '、帳號'}與紀錄會一併刪除。`)}
      </Stack>

      <ConfirmDialog open={confirm === 'close'} title="立即結束活動？" danger confirmText="結束活動"
        body={(DESKTOP ? '活動會標示為已結束，仍然可以刷卡補登與領獎。' : `報到和領取會馬上關閉，報到人員不能再刷新的紀錄，${STAFF_GRACE_HOURS} 小時內還可以登入上傳離線紀錄。`)
          + `按錯的話，${STAFF_GRACE_HOURS} 小時內可以在「活動設定」把結束時間往後延，活動就會回到按下前的狀態。${DESKTOP ? '' : '資料會保留 10 天後自動刪除。'}`}
        onClose={() => setConfirm(null)} onConfirm={() => void run(actions.close)} />
      <ConfirmDialog open={confirm === 'promote'} title="演練紀錄轉為正式？" confirmText="轉為正式"
        body={`目前有 ${event.rehearsalScans} 筆還沒撤銷的演練紀錄。轉換後會變成正式報到紀錄，計入人數、報表與匯出，無法復原。同一關卡同一人已經有正式紀錄的，以及需先入場的關卡但這個人還沒有正式入場紀錄的，不會轉換，會保留為演練紀錄。`}
        onClose={() => setConfirm(null)} onConfirm={() => void run(actions.promote)} />
      <ConfirmDialog open={confirm === 'clear'} title="清除演練紀錄？" danger confirmText="清除演練紀錄"
        body="這場活動的所有演練紀錄都會刪除，無法復原，演練模式也會關閉。正式紀錄只能在報到端逐筆撤銷，不受影響。"
        onClose={() => setConfirm(null)} onConfirm={() => void run(actions.clear)} />
      <ConfirmDialog open={confirm === 'delete'} title="刪除這場活動？" danger confirmText="刪除活動"
        body={`「${event.name}」的參加名單${DESKTOP ? '' : '、報到人員帳號'}和所有紀錄都會刪除，無法復原。`}
        onClose={() => setConfirm(null)} onConfirm={() => void run(actions.delete)} />
    </Paper>
  );
}
