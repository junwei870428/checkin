import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import QrCodeScannerIcon from '@mui/icons-material/QrCodeScanner';
import { Alert, Button, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { canExtend, deleteAt, endingSoon, eventPhase, isPrizeMode, STAFF_GRACE_MS, type EventDetail } from '../../../shared/event';
import { api, ApiError } from '../../api';
import { useAuth } from '../../auth';
import { pendingCount } from '../../components/checkin/offlineStorage';
import { rehearsalWarning } from '../../components/checkin/PhaseAlert';
import { userCacheKey } from '../../components/checkin/session';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EventStatusChip } from '../../components/EventStatusChip';
import { Loading } from '../../components/Loading';
import { useNotify } from '../../components/notify';
import { useTick } from '../../components/useTick';
import { DESKTOP } from '../../desktop';
import { fmtDate, fmtDT, fmtEventTime, fmtHM } from '../../format';
import { ChangeOwnerButton } from './event/ChangeOwnerButton';
import LogsTab from './event/LogsTab';
import OverviewTab from './event/OverviewTab';
import PrizesTab from './event/PrizesTab';
import RosterTab from './event/RosterTab';
import SettingsTab from './event/SettingsTab';
import StaffTab from './event/StaffTab';

export interface EventTabProps {
  event: EventDetail;
  reload: () => void;
}

const TABS = [
  { value: 'overview', label: '即時概況', Panel: OverviewTab },
  { value: 'roster', label: '名單與報表', Panel: RosterTab },
  { value: 'prizes', label: '獎項', Panel: PrizesTab },
  { value: 'staff', label: '報到人員帳號', Panel: StaffTab },
  { value: 'logs', label: '紀錄', Panel: LogsTab },
  { value: 'settings', label: '活動設定', Panel: SettingsTab },
].filter(t => !DESKTOP || t.value !== 'staff');

const DAY_MS = 86_400_000;

export default function EventDetailPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const [event, setEvent] = useState<EventDetail | null>(null);
  const [error, setError] = useState('');
  const notify = useNotify();
  const { me } = useAuth();
  const [openAsk, setOpenAsk] = useState(false);
  const [extendAsk, setExtendAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  useTick();

  const reload = useCallback(() => {
    api.get<EventDetail>(`/events/${encodeURIComponent(id)}`)
      .then(e => { setEvent(e); setError(''); })
      .catch(e => setError(e instanceof ApiError ? e.message : '無法載入活動，請稍後再試'));
  }, [id]);

  useEffect(() => {
    setEvent(null);
    setError('');
    reload();
  }, [reload]);

  const openNow = async () => {
    setBusy(true);
    try {
      await api.post(`/events/${encodeURIComponent(id)}/open-now`);
      notify('已提早開放，現在開始刷的都是正式紀錄', 'success');
      setEvent(null);
      reload();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : '操作失敗，請稍後再試', 'error');
    } finally {
      setBusy(false);
    }
  };

  const extendRetention = async () => {
    if (!extendAsk) return; // 視窗淡出時按鈕還按得到，連點兩下只送一次
    setBusy(true);
    try {
      const r = await api.post<{ deleteAt: number }>(`/events/${encodeURIComponent(id)}/extend-retention`);
      notify(`已延長保存，資料將於 ${fmtDate(r.deleteAt)} 自動刪除`, 'success');
    } catch (e) {
      notify(e instanceof ApiError ? e.message : '操作失敗，請稍後再試', 'error');
    } finally {
      setBusy(false);
      reload(); // 失敗時也可能已經延長（別的視窗按過，或回應沒收到），要顯示實際的刪除日期
    }
  };

  const back = (
    <Button component={Link} to="/admin/events" color="inherit" startIcon={<ArrowBackIcon />} sx={{ mb: 1 }}>所有活動</Button>
  );
  if (!event) return error ? <>{back}<Alert severity="error">{error}</Alert></> : <Loading />;

  const hasPrizes = event.stations.some(s => s.kind === 'gift' && isPrizeMode(s.giftMode));
  const verb = event.stations.some(s => s.kind === 'checkin') ? '報到' : '領獎';
  const tabs = TABS.filter(t => t.value !== 'prizes' || hasPrizes);
  const tab = tabs.find(t => t.value === params.get('tab')) ?? tabs[0];
  const now = Date.now();
  const phase = eventPhase(event, now);
  const ended = phase === 'ended';
  const scanPath = `/admin/events/${encodeURIComponent(event.id)}/checkin/stations`;
  const pending = me?.type === 'user' ? pendingCount(userCacheKey(me.id, id)) : 0;
  const endNotice = endingSoon(event, now)
    ? `活動將在 ${fmtHM(event.endAt)} 結束，需要延長請到「活動設定」修改結束時間`
    : canExtend(event, now)
      ? `可在 ${fmtHM(event.endAt + STAFF_GRACE_MS)} 前延長結束時間${DESKTOP ? '' : '，延長後報到手機約一分鐘內會自動恢復，不用重新登入'}`
      : '';
  const openTab = (v: string) => { setParams({ tab: v }, { replace: true }); reload(); };
  return (
    <>
      {back}
      <Stack direction="row" spacing={1.5} sx={{ mb: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="h5" sx={{ fontWeight: 700 }}>{event.name}</Typography>
        <EventStatusChip event={event} />
        <Button
          component={Link}
          to={scanPath}
          variant="outlined"
          size="small"
          startIcon={<QrCodeScannerIcon />}
        >
          {DESKTOP && verb === '報到' ? '掃描報到與領獎' : !DESKTOP && ended ? '補登／上傳離線紀錄' : `掃描${verb}`}
        </Button>
        {(phase === 'not_started' || phase === 'rehearsal') && (
          <Button variant="contained" color="warning" size="small" startIcon={<LockOpenIcon />} disabled={busy} onClick={() => setOpenAsk(true)}>
            提早開放{verb}
          </Button>
        )}
      </Stack>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body2" color="text.secondary">{fmtEventTime(event)}{!DESKTOP && `｜承辦人 ${event.ownerName}`}</Typography>
        {!DESKTOP && me?.type === 'user' && me.role === 'admin' && <ChangeOwnerButton event={event} reload={reload} />}
      </Stack>
      {pending > 0 && (
        <Alert severity="warning" sx={{ mt: 2 }} action={<Button component={Link} to={scanPath} color="inherit" size="small">前往掃描畫面</Button>}>
          這台裝置還有 {pending} 筆離線紀錄沒有上傳
        </Alert>
      )}
      {phase === 'rehearsal' && event.startAt - now <= DAY_MS && (
        <Alert severity="warning" sx={{ mt: 2 }}>{rehearsalWarning(event.startAt, `請按「提早開放${verb}」`)}</Alert>
      )}
      {endNotice && (
        <Alert
          severity="warning"
          sx={{ mt: 2 }}
          action={tab.value === 'settings' ? undefined : <Button color="inherit" size="small" onClick={() => openTab('settings')}>前往活動設定</Button>}
        >
          {endNotice}
        </Alert>
      )}
      {DESKTOP && ended && <Alert severity="info" sx={{ mt: 2 }}>活動已結束，仍然可以刷卡補登與領獎，紀錄的時間是刷卡當下的時間。</Alert>}
      {!DESKTOP && ended && (
        <Alert
          severity="warning"
          sx={{ mt: 2 }}
          action={!event.retentionExtended && now < event.deleteAt
            ? <Button color="inherit" size="small" disabled={busy} onClick={() => setExtendAsk(true)}>延長保存</Button>
            : undefined}
        >
          活動已結束，報到人員不能再刷新的紀錄，{fmtDT(event.endAt + STAFF_GRACE_MS)} 前還可以登入上傳離線紀錄。漏刷的人請按「補登／上傳離線紀錄」補登，紀錄的時間是補登當下的時間。資料將於 {fmtDate(event.deleteAt)} 自動刪除{event.retentionExtended && '（已延長過，不能再延長）'}，需要的話請先匯出報表。
        </Alert>
      )}
      {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      <Tabs
        value={tab.value}
        onChange={(_, v: string) => openTab(v)}
        variant="scrollable"
        sx={{ mt: 2, mb: 3, borderBottom: 1, borderColor: 'divider' }}
      >
        {tabs.map(t => <Tab key={t.value} value={t.value} label={t.label} />)}
      </Tabs>
      <tab.Panel event={event} reload={reload} />
      <ConfirmDialog open={openAsk} title={`提早開放${verb}？`} confirmText="立即開放"
        body={`正式${verb}立即開始，演練模式關閉；已有的演練紀錄不會自動變成正式紀錄。開始時間會改成現在，結束時間不變。需要的話，開放後可以到「活動設定」的進階操作把演練紀錄轉為正式。`}
        onClose={() => setOpenAsk(false)} onConfirm={() => void openNow()} />
      <ConfirmDialog open={extendAsk} title="延長保存這場活動的資料？" confirmText="延長保存"
        body={`刪除日期會改成 ${fmtDate(deleteAt({ ...event, retentionExtended: true }))}（活動結束後 30 天）。每場活動只能延長一次，延長後不能取消。`}
        onClose={() => setExtendAsk(false)} onConfirm={() => void extendRetention()} />
    </>
  );
}
