import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import KeyboardIcon from '@mui/icons-material/Keyboard';
import LogoutIcon from '@mui/icons-material/Logout';
import PersonSearchIcon from '@mui/icons-material/PersonSearch';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import {
  Alert, AppBar, Box, Button, Chip, Container, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, LinearProgress, Paper, Stack,
  TextField, ToggleButton, ToggleButtonGroup, Toolbar, Tooltip, Typography, useMediaQuery,
} from '@mui/material';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import type { CheckinContext, CheckinStation, Device, ScanRequest, ScanResponse, VoidRequest, VoidResponse } from '../../../shared/checkin';
import { isPrizeMode, STAFF_GRACE_HOURS } from '../../../shared/event';
import { api, ApiError } from '../../api';
import { useAuth } from '../../auth';
import { CameraPanel } from '../../components/checkin/CameraPanel';
import { errorMessage, loadCheckinContext, updateCachedCount, useLoad } from '../../components/checkin/data';
import { FailedList } from '../../components/checkin/FailedList';
import { feedback, primeAudio } from '../../components/checkin/feedback';
import { ManualPanel } from '../../components/checkin/ManualPanel';
import { PhaseAlert } from '../../components/checkin/PhaseAlert';
import { RecentList } from '../../components/checkin/RecentList';
import { ResultOverlay } from '../../components/checkin/ResultOverlay';
import { phaseAfterScan, recordFromError, recordFromResponse, useRecent, type ScanRecord } from '../../components/checkin/scanRecord';
import { ScannerPanel } from '../../components/checkin/ScannerPanel';
import { useCheckinSession, type CheckinSession } from '../../components/checkin/session';
import { useWakeLock } from '../../components/checkin/wakeLock';
import { isNetworkError, newClientId, useOffline } from '../../components/checkin/offline';
import { decideOffline } from '../../components/checkin/offlineDecide';
import { classifyUploadError, replaySummary, type ReplayOutcome } from '../../components/checkin/offlineQueue';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Loading } from '../../components/Loading';
import { useNotify } from '../../components/notify';
import { PRIZE_NO_MAX } from '../../../shared/events-admin';

const MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const DEVICE: Device = MOBILE ? 'mobile' : 'desktop';
const DAY_MS = 86_400_000;
const SCAN_TIMEOUT_MS = 5_000;
/** 禮品關卡不能離線登記，等久一點也比直接失敗好 */
const GIFT_TIMEOUT_MS = 12_000;

const OFFLINE_TITLE: Record<'ended' | 'not_started' | 'not_in_list' | 'need_online', string> = {
  need_online: '需要連線才能登記',
  ended: '活動已結束',
  not_started: '活動尚未開始',
  not_in_list: '不在本活動名單',
};

type Mode = 'scanner' | 'camera' | 'manual';

export default function ScanPage() {
  const session = useCheckinSession();
  const [params] = useSearchParams();
  const stationId = params.get('station');
  const { state, retry } = useLoad(() => loadCheckinContext(session));

  if (!stationId) return <Navigate to={session.stationsPath} replace />;
  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error') {
    return (
      <Container maxWidth="sm" sx={{ py: 4 }}>
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={retry}>重試</Button>}>
          {state.message}
        </Alert>
      </Container>
    );
  }
  const station = state.data.stations.find(s => s.id === stationId);
  if (!station) return <Navigate to={session.stationsPath} replace />;
  return <ScanScreen key={station.id} ctx={state.data} station={station} session={session} />;
}

function ScanScreen({ ctx, station, session }: { ctx: CheckinContext; station: CheckinStation; session: CheckinSession }) {
  const navigate = useNavigate();
  const notify = useNotify();
  const { logout } = useAuth();
  const narrow = useMediaQuery('(max-width:700px)', { noSsr: true });
  const [mode, setMode] = useState<Mode>(() => (MOBILE || narrow ? 'camera' : 'scanner'));
  const [phase, setPhase] = useState(ctx.phase);
  const [count, setCountState] = useState(station.passedCount);
  const setCount = useCallback((n: number) => {
    setCountState(n);
    updateCachedCount(session.cacheKey, station.id, n);
  }, [session.cacheKey, station.id]);
  const [overlay, setOverlay] = useState<ScanRecord | null>(null);
  const { list, add, markVoided, update } = useRecent(station.id);
  const closeOverlay = useCallback(() => setOverlay(null), []);
  useWakeLock();
  const [leaveAsk, setLeaveAsk] = useState(false);

  const onReplay = useCallback((outcomes: ReplayOutcome[]) => {
    for (const o of outcomes) {
      if ('error' in o) {
        update(o.item.clientId, { status: 'error', title: `上傳失敗：${o.error}`, detail: null });
        continue;
      }
      const r = recordFromResponse(o.res, { code: o.item.code, manual: o.item.manual }, station, ctx.stations);
      if (o.res.status === 'ok') {
        update(o.item.clientId, { status: 'ok', title: r.title, detail: '已補送', scanId: r.scanId, voided: false });
        if (o.item.stationId === station.id && o.res.rehearsal === (phase === 'rehearsal')) setCount(o.res.passedCount);
      } else {
        update(o.item.clientId, { status: o.res.status, title: `補送時發現：${r.title}`, detail: r.detail });
      }
    }
    const summary = replaySummary(outcomes);
    notify(summary.message, summary.severity);
  }, [update, station, ctx.stations, phase, notify]);
  const off = useOffline(session, ctx.event, onReplay);
  const pendingHere = off.queue.filter(q => q.stationId === station.id).length;

  useEffect(() => {
    const opts = { capture: true };
    document.addEventListener('pointerdown', primeAudio, opts);
    document.addEventListener('keydown', primeAudio, opts);
    return () => {
      document.removeEventListener('pointerdown', primeAudio, opts);
      document.removeEventListener('keydown', primeAudio, opts);
    };
  }, []);

  const syncContext = useCallback(() => {
    loadCheckinContext(session)
      .then(c => {
        setPhase(c.phase);
        const s = c.stations.find(x => x.id === station.id);
        if (s) setCount(s.passedCount);
      })
      .catch(() => {});
  }, [session, station.id, setCount]);

  const { event } = off;
  useEffect(() => {
    if (event !== ctx.event) syncContext();
    const timers = [event.startAt, event.endAt].map(t => t + 1000 - Date.now()).filter(d => d > 0 && d <= DAY_MS).map(d => setTimeout(syncContext, d));
    return () => timers.forEach(clearTimeout);
  }, [event, ctx.event, syncContext]);

  // 現場抽的獎項關卡：先不帶編號送出，伺服器檢查都通過後回 need_prize_no，才跳出輸入扭蛋編號的視窗
  const [drawFor, setDrawFor] = useState<{ code: string; manual: boolean } | null>(null);
  const [sending, setSending] = useState(0);
  const drawOpen = useRef(false);
  drawOpen.current = drawFor !== null;

  const submit = useCallback(async (raw: string, manual = false, prizeNo?: number) => {
    const code = raw.trim();
    if (!code) return;
    const attempt = { code, manual, prizeNo };
    const clientId = newClientId();
    let record: ScanRecord | null = null;
    let serverBusy = false;
    const gift = station.kind === 'gift';
    // 禮品關卡沒有離線可以退，之前判定離線也照樣送出，連得上就馬上恢復
    if (off.online || gift) {
      setSending(n => n + 1);
      try {
        const body: ScanRequest = { stationId: station.id, code, manual, device: DEVICE, clientId, prizeNo };
        const res = await api.post<ScanResponse>(`${session.apiBase}/scan`, body, { timeoutMs: gift ? GIFT_TIMEOUT_MS : SCAN_TIMEOUT_MS });
        off.markOnline();
        setCount(res.passedCount);
        setPhase(p => phaseAfterScan(res, p, event.endAt));
        if (res.employee && res.status !== 'error') off.notePassed(station.id, res.employee.empNo, res.rehearsal);
        record = recordFromResponse(res, attempt, station, ctx.stations);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'need_prize_no') {
          setDrawFor({ code, manual });
          return;
        }
        const err = classifyUploadError(e);
        if (err.kind === 'auth') return;
        if (err.kind === 'permanent') record = recordFromError(err.message, attempt);
        else if (isNetworkError(e)) off.markOffline();
        else serverBusy = true;
      } finally {
        setSending(n => n - 1);
      }
    }
    if (!record) {
      const now = off.now();
      const d = decideOffline(event, station, code, off.data, now, { allowEnded: !!session.backTo });
      const base = { ...attempt, id: clientId, clientId, at: now, rehearsal: d.rehearsal, employee: d.employee, scanId: null, voided: false };
      if (d.kind === 'queue') {
        off.enqueue({ clientId, stationId: station.id, code, manual, device: DEVICE, scannedAt: now }, d.employee.empNo);
        record = { ...base, status: 'queued', title: `${station.name}已記錄（待上傳）`, detail: serverBusy ? '伺服器暫時沒有回應，稍後會自動上傳' : navigator.onLine ? '連不上伺服器，稍後會自動上傳' :'離線中，恢復連線後自動上傳' };
      } else if (d.kind === 'dup') {
        record = { ...base, status: 'dup', title: `此人已${station.name}`, detail: '離線判斷：這台手機的紀錄顯示已通過' };
      } else {
        const detail = d.reason === 'need_online'
          ? (serverBusy ? '伺服器暫時沒有回應，請稍後重新刷卡' : '禮品關卡不能離線登記，恢復連線後請重新刷卡')
          : d.reason === 'not_in_list' ? `讀到的內容：${code}（離線判斷）` : null;
        record = { ...base, status: 'error', title: OFFLINE_TITLE[d.reason], detail };
      }
    }
    feedback(record.status);
    setOverlay(record);
    add(record);
  }, [session.apiBase, session.backTo, station, ctx.stations, event, add, off]);

  // 輸入扭蛋編號的視窗開著時，相機或掃描槍讀到的碼一律不處理
  const handleCode = useCallback((raw: string, manual = false) => {
    if (!drawOpen.current) void submit(raw, manual);
  }, [submit]);

  const voidScan = async (r: ScanRecord) => {
    if (r.status === 'queued' && r.clientId) {
      if (off.dequeue(r.clientId, r.employee?.empNo ?? null)) update(r.clientId, { voided: true });
      notify(`已撤銷 ${r.employee?.name ?? r.code} 的${station.name}（尚未上傳）`, 'info');
      return;
    }
    const scanId = r.scanId;
    if (!scanId) return;
    const body: VoidRequest = { scanId };
    const forget = () => {
      markVoided(scanId);
      if (r.employee) off.removePassed(station.id, r.employee.empNo, r.rehearsal);
    };
    try {
      const res = await api.post<VoidResponse>(`${session.apiBase}/void`, body);
      forget();
      if (r.rehearsal === (phase === 'rehearsal')) setCount(res.passedCount);
      notify(`已撤銷 ${r.employee?.name ?? r.code} 的${station.name}`, 'info');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return;
      const already = e instanceof ApiError && e.code === 'already_voided';
      if (already) forget();
      notify(errorMessage(e), already ? 'info' : 'error');
    }
  };

  const leave = () => {
    if (session.backTo) navigate(session.backTo);
    else void logout();
  };

  const rehearsal = phase === 'rehearsal';
  const gift = station.kind === 'gift';
  const prizeMode = gift && isPrizeMode(station.giftMode);
  const quota = gift && station.giftMode === 'souvenir' ? station.giftQuantity : null;
  const total = prizeMode ? station.prizeCount : quota ?? off.people?.length ?? ctx.scopeTotal;
  const done = count + pendingHere;
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const countLabel = rehearsal ? '演練人數' : prizeMode ? '已領獎' : quota !== null ? '已發出' : '已通過';
  const unit = prizeMode ? '項' : quota !== null ? '份' : '人';

  return (
    <Box sx={{ minHeight: '100%' }}>
      <AppBar position="sticky" sx={{ top: 'env(safe-area-inset-top, 0px)' }}>
        <Toolbar sx={{ gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="caption" noWrap sx={{ opacity: 0.85, display: 'block' }}>{ctx.event.name}</Typography>
            <Typography variant="h6" noWrap sx={{ fontWeight: 700 }}>{station.name}</Typography>
          </Box>
          {rehearsal && <Chip size="small" color="warning" label="演練" sx={{ fontWeight: 700 }} />}
          <Chip size="small" label={session.label} sx={{ bgcolor: 'rgba(255,255,255,.18)', color: 'inherit' }} />
          {ctx.stations.length > 1 && (
            <Tooltip title="切換關卡">
              <IconButton color="inherit" onClick={() => navigate(session.stationsPath)}><SwapHorizIcon /></IconButton>
            </Tooltip>
          )}
          <Tooltip title={session.backTo ? '回後台' : '登出'}>
            <IconButton color="inherit" onClick={() => (off.queue.length ? setLeaveAsk(true) : leave())}>
              {session.backTo ? <ArrowBackIcon /> : <LogoutIcon />}
            </IconButton>
          </Tooltip>
        </Toolbar>
        {sending > 0 && <LinearProgress color="inherit" aria-label="登記中" sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 }} />}
      </AppBar>

      <Container maxWidth="sm" sx={{ py: 2 }}>
        <PhaseAlert phase={phase} startAt={event.startAt} backend={!!session.backTo} />
        {(!off.online || off.queue.length > 0) && (
          <Alert severity={off.online ? 'info' : 'warning'} sx={{ mb: 2 }}>
            {off.online
              ? `正在上傳離線紀錄，還有 ${off.queue.length} 筆`
              : gift
                ? `${navigator.onLine ? '連不上伺服器' : '離線中'}：禮品關卡需要連線才能登記，刷卡時會重新連線，連不上就不會記錄`
                : `${navigator.onLine ? '連不上伺服器' : '離線中'}：刷卡會先存在這台手機，恢復連線後自動上傳。待上傳 ${off.queue.length} 筆`}
          </Alert>
        )}
        <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
          <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
            <Typography color="text.secondary">{countLabel}</Typography>
            <Typography>
              <Box component="span" sx={{ fontSize: 30, fontWeight: 700 }}>{done}</Box>
              <Box component="span" sx={{ color: 'text.secondary' }}> / {total} {unit}</Box>
            </Typography>
          </Stack>
          <LinearProgress
            variant="determinate"
            value={pct}
            color={rehearsal ? 'warning' : 'primary'}
            sx={{ mt: 1, height: 8, borderRadius: 4 }}
          />
          {quota !== null && !rehearsal && (
            <Typography variant="body2" color={done >= quota ? 'error' : 'text.secondary'} sx={{ mt: 1 }}>
              {done >= quota ? '已全部發完，再刷會顯示「禮品已發完」' : `還剩 ${quota - done} 份`}
            </Typography>
          )}
        </Paper>

        <ToggleButtonGroup
          exclusive
          fullWidth
          color="primary"
          value={mode}
          onChange={(_, v: Mode | null) => { if (v) setMode(v); }}
          sx={{ mb: 2 }}
        >
          <ToggleButton value="scanner"><KeyboardIcon sx={{ mr: 1 }} />掃描槍</ToggleButton>
          <ToggleButton value="camera"><PhotoCameraIcon sx={{ mr: 1 }} />相機</ToggleButton>
          <ToggleButton value="manual"><PersonSearchIcon sx={{ mr: 1 }} />手動</ToggleButton>
        </ToggleButtonGroup>

        {mode === 'scanner' && <ScannerPanel onCode={handleCode} />}
        {mode === 'camera' && <CameraPanel onCode={handleCode} />}
        {mode === 'manual' && <ManualPanel people={off.people} onCode={handleCode} />}

        <FailedList items={off.failed} stations={ctx.stations} onResolve={off.resolveFailed} />
        <RecentList records={list} stationName={station.name} canRescan={!!session.backTo || phase !== 'ended'} onVoid={voidScan} />
      </Container>

      {drawFor && (
        <DrawDialog
          person={off.people?.find(x => x.empNo === drawFor.code)?.name ?? null}
          code={drawFor.code}
          onCancel={() => setDrawFor(null)}
          onSubmit={no => { setDrawFor(null); void submit(drawFor.code, drawFor.manual, no); }}
        />
      )}
      {overlay && <ResultOverlay key={overlay.id} record={overlay} onClose={closeOverlay} />}
      <ConfirmDialog
        open={leaveAsk}
        title="還有紀錄沒有上傳"
        confirmText={session.backTo ? '仍要離開' : '仍要登出'}
        danger
        body={session.backTo
          ? `這台裝置還有 ${off.queue.length} 筆離線紀錄沒有上傳。離開後紀錄會留在這台裝置，之後用同一個帳號回到這個活動的掃描畫面、恢復連線後會繼續上傳，活動結束後也可以回來上傳。`
          : `這台手機還有 ${off.queue.length} 筆離線紀錄沒有上傳。登出後紀錄會留在這台手機，用同一個帳號重新登入、恢復連線後會繼續上傳。活動結束後 ${STAFF_GRACE_HOURS} 小時內還可以登入上傳，超過就只能請活動承辦人補登。`}
        onClose={() => setLeaveAsk(false)}
        onConfirm={leave}
      />
    </Box>
  );
}

const PAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'] as const;
/** 按鈕按下時不搶走焦點，焦點一直留在視窗上，鍵盤（含掃描槍）的按鍵才擋得住 */
const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();

/**
 * 扭蛋編號只能點下方的數字鍵輸入，鍵盤打字與 Enter 一律不處理：
 * 掃描槍在視窗開著時誤刷到下一張識別證，不會被當成編號，也不會直接登記
 */
function DrawDialog({ person, code, onCancel, onSubmit }: { person: string | null; code: string; onCancel: () => void; onSubmit: (no: number) => void }) {
  const [value, setValue] = useState('');
  const [typed, setTyped] = useState(false);
  const no = /^\d{1,4}$/.test(value) ? Number(value) : 0;
  const ok = no >= 1 && no <= PRIZE_NO_MAX;
  const press = (k: (typeof PAD_KEYS)[number]) => {
    setTyped(false);
    setValue(v => (k === 'clear' ? '' : k === 'back' ? v.slice(0, -1) : (v + k).slice(0, 4)));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key.length === 1 || e.key === 'Enter') setTyped(true);
  };
  return (
    <Dialog open fullWidth maxWidth="xs" onClose={onCancel} onKeyDown={onKeyDown}>
      <DialogTitle sx={{ fontWeight: 700 }}>輸入扭蛋編號</DialogTitle>
      <DialogContent>
        <Typography sx={{ mb: 2 }}>
          {person ? `${person}（${code}）` : `工號 ${code}`} 抽到第幾項？
        </Typography>
        <TextField
          fullWidth
          label="扭蛋上的編號"
          value={value}
          error={typed || (value !== '' && !ok)}
          helperText={typed ? '編號請點下方的數字，鍵盤與掃描槍輸入不會記錄' : value !== '' && !ok ? `請輸入 1 到 ${PRIZE_NO_MAX} 的數字` : ' '}
          slotProps={{ htmlInput: { readOnly: true, tabIndex: -1, inputMode: 'none', style: { fontSize: 32, textAlign: 'center' } } }}
        />
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 1 }}>
          {PAD_KEYS.map(k => (
            <Button
              key={k}
              variant={k === 'clear' || k === 'back' ? 'text' : 'outlined'}
              onMouseDown={keepFocus}
              onClick={() => press(k)}
              aria-label={k === 'clear' ? '清除' : k === 'back' ? '刪除一位' : k}
              sx={{ height: 64, fontSize: k === 'clear' || k === 'back' ? 18 : 28, fontWeight: 700 }}
            >
              {k === 'clear' ? '清除' : k === 'back' ? '⌫' : k}
            </Button>
          ))}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button size="large" onMouseDown={keepFocus} onClick={onCancel}>取消</Button>
        <Button size="large" variant="contained" disabled={!ok} onMouseDown={keepFocus} onClick={() => onSubmit(no)}>登記</Button>
      </DialogActions>
    </Dialog>
  );
}
