import SaveIcon from '@mui/icons-material/Save';
import { Alert, Box, Button, FormControlLabel, Paper, Stack, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { canExtend, eventPhase, STAFF_GRACE_HOURS, STAFF_GRACE_MS, type EventDetail, type Scope } from '../../../../shared/event';
import { END_IN_PAST, EXTEND_IN_PAST, NAME_MAX, startHint, type UpdateEventBody } from '../../../../shared/events-admin';
import { api, ApiError } from '../../../api';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useNotify } from '../../../components/notify';
import { DESKTOP } from '../../../desktop';
import { fmtHM, fromLocalInput, toLocalInput } from '../../../format';
import type { EventTabProps } from '../EventDetailPage';
import { AdvancedActions } from './settings/AdvancedActions';
import { ScopeEditor } from './settings/ScopeEditor';
import { parseQuantity, StationsEditor, toDraftStation, type DraftStation } from './settings/StationsEditor';

interface Draft {
  name: string;
  start: string;
  end: string;
  scope: Scope;
  stations: DraftStation[];
  version: number;
}

const toDraft = (e: EventDetail): Draft => ({
  name: e.name,
  start: toLocalInput(e.startAt),
  end: toLocalInput(e.endAt),
  scope: e.scope,
  stations: e.stations.map(toDraftStation),
  version: e.version,
});

export default function SettingsTab({ event, reload }: EventTabProps) {
  const notify = useNotify();
  const [draft, setDraft] = useState(() => toDraft(event));
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [askClear, setAskClear] = useState(false);
  const resetOnReload = useRef(false);

  useEffect(() => {
    if (!resetOnReload.current) return;
    resetOnReload.current = false;
    setDraft(toDraft(event));
  }, [event]);

  const reloadAndReset = () => {
    resetOnReload.current = true;
    reload();
  };

  const now = Date.now();
  const ended = eventPhase(event, now) === 'ended';
  const extendable = canExtend(event, now);
  // 輸入框只到分鐘：結束後沒改過時間就送回原值，不然少掉的秒數會被當成修改
  const endKept = ended && draft.end === toLocalInput(event.endAt);
  const startAt = ended ? event.startAt : fromLocalInput(draft.start);
  const endAt = endKept ? event.endAt : fromLocalInput(draft.end);
  const scopeEmpty = (draft.scope.type === 'plants' && !draft.scope.plants.length) || (draft.scope.type === 'depts' && !draft.scope.depts.length);
  const endPast = !endKept && endAt <= now;
  const valid = !!draft.name.trim() && endAt > startAt && !endPast && !scopeEmpty && draft.stations.every(s => s.name.trim() && parseQuantity(s.giftQuantity) !== undefined);
  const clearsAdhoc = draft.scope.type !== event.scope.type && event.adhocCount > 0;

  const save = async () => {
    setBusy(true);
    setError('');
    setStale(false);
    try {
      const body: UpdateEventBody = {
        name: draft.name.trim(),
        startAt,
        endAt,
        scope: draft.scope,
        stations: draft.stations.map(s => ({
          id: s.id, name: s.name.trim(), requireCheckin: s.requireCheckin,
          giftMode: s.giftMode, giftQuantity: s.giftMode === 'souvenir' ? parseQuantity(s.giftQuantity) ?? null : null,
        })),
        version: draft.version,
      };
      await api.put(`/events/${encodeURIComponent(event.id)}`, body);
      notify('已儲存活動設定', 'success');
      reloadAndReset();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '儲存失敗，請稍後再試');
      setStale(e instanceof ApiError && e.code === 'stale');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack spacing={3}>
      <Paper variant="outlined" sx={{ p: 3 }}>
        <Typography sx={{ fontWeight: 700, mb: 2 }}>基本資料</Typography>
        <Stack spacing={2}>
          <TextField label="活動名稱" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })}
            error={!draft.name.trim()} slotProps={{ htmlInput: { maxLength: NAME_MAX } }} />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField label="開始時間" type="datetime-local" fullWidth disabled={ended} value={draft.start}
              onChange={e => setDraft({ ...draft, start: e.target.value })} helperText={ended ? undefined : startHint(!event.stations.some(s => s.kind === 'checkin'))}
              slotProps={{ inputLabel: { shrink: true } }} />
            <TextField label="結束時間" type="datetime-local" fullWidth disabled={ended && !extendable} value={draft.end}
              onChange={e => setDraft({ ...draft, end: e.target.value })} error={endPast || (!endKept && endAt <= startAt)}
              slotProps={{ inputLabel: { shrink: true } }} />
          </Stack>
          {ended && (
            <Typography variant="body2" color="text.secondary">
              {extendable
                ? `活動已結束，開始時間不能再修改。需要延長的話，請在 ${fmtHM(event.endAt + STAFF_GRACE_MS)} 前把結束時間改到${event.startAt > now ? '開始時間' : '現在'}之後，再按「儲存設定」。`
                : `活動已結束超過 ${STAFF_GRACE_HOURS} 小時，開始與結束時間不能再修改。`}
            </Typography>
          )}
          <Typography variant="body2" color="text.secondary">{DESKTOP ? '活動代碼' : '帳號代碼'}：{event.code}（建立後不能修改）</Typography>
        </Stack>
      </Paper>

      <ScopeEditor event={event} scope={draft.scope} onChange={scope => setDraft({ ...draft, scope })} onMembersChanged={reload} />
      <StationsEditor stations={draft.stations} onChange={stations => setDraft({ ...draft, stations })} />

      <Stack spacing={1.5}>
        {error && (
          <Alert
            severity="error"
            action={stale ? <Button color="inherit" size="small" onClick={() => { setError(''); reloadAndReset(); }}>重新載入</Button> : undefined}
          >
            {error}
          </Alert>
        )}
        {endPast && <Alert severity="warning">{ended ? EXTEND_IN_PAST : END_IN_PAST}</Alert>}
        <Stack direction="row" spacing={1.5}>
          <Button variant="contained" size="large" startIcon={<SaveIcon />} disabled={!valid || busy} onClick={() => (clearsAdhoc ? setAskClear(true) : void save())}>
            儲存設定
          </Button>
          <Button size="large" disabled={busy} onClick={() => { setDraft(toDraft(event)); setError(''); }}>還原</Button>
        </Stack>
      </Stack>

      <RehearsalCard event={event} reload={reload} />
      <AdvancedActions event={event} onClosed={reloadAndReset} reload={reload} />

      <ConfirmDialog
        open={askClear}
        title="會移除臨時加入的人員"
        body={`參加範圍改成另一種類型後，之前臨時加入的 ${event.adhocCount} 位人員會從這場活動移除，不能再報到。還需要的人請在儲存後重新加入。`}
        confirmText="移除並儲存"
        danger
        onClose={() => setAskClear(false)}
        onConfirm={() => void save()}
      />
    </Stack>
  );
}

function RehearsalCard({ event, reload }: EventTabProps) {
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const phase = eventPhase(event, Date.now());
  const editable = phase === 'not_started' || phase === 'rehearsal';

  const toggle = async (on: boolean) => {
    setBusy(true);
    try {
      await api.post(`/events/${encodeURIComponent(event.id)}/rehearsal`, { on });
      notify(on ? '已開啟演練模式' : '已關閉演練模式', 'success');
      reload();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : '操作失敗，請稍後再試', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Paper variant="outlined" sx={{ p: 3 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
        <Box sx={{ flex: 1 }}>
          <Typography sx={{ fontWeight: 700, mb: 0.5 }}>演練模式</Typography>
          <Typography variant="body2" color="text.secondary">
            {editable
              ? '開啟後，報到人員可以在開始時間前用正式設備與名單試掃。演練紀錄與正式紀錄分開，不計入報表與匯出；開始時間一到自動失效。'
              : phase === 'ended'
                ? '活動已結束，不能切換演練模式。'
                : '活動已開始，演練模式已失效，之後的掃描都是正式紀錄。'}
          </Typography>
        </Box>
        <FormControlLabel
          control={<Switch checked={editable && event.rehearsal} disabled={!editable || busy} onChange={e => void toggle(e.target.checked)} />}
          label={editable && event.rehearsal ? '演練中' : '關閉'}
        />
      </Stack>
    </Paper>
  );
}
