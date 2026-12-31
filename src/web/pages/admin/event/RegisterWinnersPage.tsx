import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CheckBoxIcon from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import KeyboardIcon from '@mui/icons-material/Keyboard';
import PersonSearchIcon from '@mui/icons-material/PersonSearch';
import {
  Alert, AppBar, Box, Button, Chip, Container, IconButton, LinearProgress, Paper, Stack, ToggleButton, ToggleButtonGroup, Toolbar, Tooltip, Typography,
} from '@mui/material';
import { useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { CheckinPerson, ScanRequest, ScanResponse, VoidRequest } from '../../../../shared/checkin';
import type { EventDetail } from '../../../../shared/event';
import type { PrizeRow, RegisterWinnerBody, RegisterWinnerResult } from '../../../../shared/events-admin';
import type { EventRoster } from '../../../../shared/reports';
import { api, ApiError } from '../../../api';
import { errorMessage, useLoad } from '../../../components/checkin/data';
import { feedback } from '../../../components/checkin/feedback';
import { ManualPanel } from '../../../components/checkin/ManualPanel';
import { retryOnNetwork } from '../../../components/checkin/retry';
import { ScannerPanel } from '../../../components/checkin/ScannerPanel';
import { useWakeLock } from '../../../components/checkin/wakeLock';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { Loading } from '../../../components/Loading';
import { useNotify } from '../../../components/notify';
import { prizeGroups } from '../../../prizeGroups';
import { claimedMessage, failedMessage, notClaimedMessage, registeredMessage, type RegisterKind, type RegisterMessage } from '../../../registerWinner';

/** 每次等 2 秒，沒回應就重送，最多 6 次。同一個人重送不會多登記 */
const ATTEMPT_MS = 2_000;
const TRIES = 6;

const LOOK: Record<RegisterKind, { bg: string; fg: string }> = {
  ok: { bg: '#1B7F3B', fg: '#FFFFFF' },
  dup: { bg: '#F2A900', fg: '#1F1600' },
  full: { bg: '#6A1B9A', fg: '#FFFFFF' },
  error: { bg: '#C62828', fg: '#FFFFFF' },
};

/** 跟領獎掃描畫面的藍色區分，避免兩個畫面用錯 */
const BAR = '#8A1C4A';

const onSiteKey = (stationId: string) => `ck.onsite.${stationId}`;

/** 當場發獎的獎項名稱。存在這台電腦，離開畫面或重開後不用重新勾選 */
function storedOnSite(stationId: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(onSiteKey(stationId)) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export default function RegisterWinnersPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const sid = params.get('station') ?? '';
  const eventUrl = `/events/${encodeURIComponent(id)}`;
  const stationUrl = `${eventUrl}/stations/${encodeURIComponent(sid)}`;
  const { state, retry } = useLoad(() => Promise.all([api.get<EventDetail>(eventUrl), api.get<PrizeRow[]>(`${stationUrl}/prizes`)]));

  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error') {
    return (
      <Container maxWidth="sm" sx={{ py: 4 }}>
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={retry}>重試</Button>}>{state.message}</Alert>
      </Container>
    );
  }
  const [event, prizes] = state.data;
  const station = event.stations.find(s => s.id === sid);
  if (station?.giftMode !== 'prize') return <Navigate to={`/admin${eventUrl}?tab=prizes`} replace />;
  return <RegisterScreen event={event} stationId={station.id} stationName={station.name} stationUrl={stationUrl} initial={prizes} />;
}

function RegisterScreen({ event, stationId, stationName, stationUrl, initial }: { event: EventDetail; stationId: string; stationName: string; stationUrl: string; initial: PrizeRow[] }) {
  const navigate = useNavigate();
  const notify = useNotify();
  const [prizes, setPrizes] = useState(initial);
  const [current, setCurrent] = useState('');
  const [message, setMessage] = useState<RegisterMessage | null>(null);
  const [sending, setSending] = useState(0);
  const [mode, setMode] = useState<'scanner' | 'manual'>('scanner');
  const [people, setPeople] = useState<CheckinPerson[] | null>(null);
  const [undo, setUndo] = useState<PrizeRow | null>(null);
  const [onSite, setOnSite] = useState(() => storedOnSite(stationId));
  /** 掃得比伺服器回應快時照順序送出 */
  const queue = useRef(Promise.resolve());
  const refreshes = useRef(0);
  useWakeLock();

  const groups = prizeGroups(prizes.map(p => ({ no: String(p.no), name: p.name, winner: p.winner ?? '', saved: p })));
  const group = groups.find(g => g.name === current);
  const claimNow = onSite.includes(current);
  const checkinUrl = `/events/${encodeURIComponent(event.id)}/checkin`;
  const winners = prizes.filter(p => p.winner && p.name === current).reverse();

  /** 每次登記後都重新讀取，別台電腦登記的人也會出現。只採用最後一次的結果 */
  const refresh = () => {
    const n = ++refreshes.current;
    api.get<PrizeRow[]>(`${stationUrl}/prizes`).then(rows => { if (n === refreshes.current) setPrizes(rows); }, () => {});
  };

  const show = (m: RegisterMessage) => {
    feedback(m.kind);
    setMessage(m);
  };

  const toggleOnSite = () => {
    const next = claimNow ? onSite.filter(n => n !== current) : [...onSite, current];
    setOnSite(next);
    try {
      localStorage.setItem(onSiteKey(stationId), JSON.stringify(next));
    } catch {
    }
  };

  /** 當場發獎：登記後照領獎的規則再送一次。沒成功時得獎登記還在，再掃一次就會補上 */
  const claim = async (r: RegisterWinnerResult, manual: boolean) => {
    const body: ScanRequest = { stationId, code: r.employee.empNo, manual, clientId: crypto.randomUUID() };
    try {
      return claimedMessage(r, await retryOnNetwork(() => api.post<ScanResponse>(`${checkinUrl}/scan`, body, { timeoutMs: ATTEMPT_MS }), TRIES));
    } catch (e) {
      return notClaimedMessage(r, `${errorMessage(e)}。請再掃一次`);
    }
  };

  const register = async (body: RegisterWinnerBody, manual: boolean) => {
    setSending(n => n + 1);
    try {
      const r = await retryOnNetwork(() => api.post<RegisterWinnerResult>(`${stationUrl}/winners`, body, { timeoutMs: ATTEMPT_MS }), TRIES);
      show(claimNow ? await claim(r, manual) : registeredMessage(r));
    } catch (e) {
      show(failedMessage(e));
    } finally {
      setSending(n => n - 1);
    }
    refresh();
  };

  const onCode = (raw: string) => {
    const code = raw.trim();
    if (!code) return;
    if (!current) {
      show({ kind: 'error', title: '請先選擇獎項', person: null, detail: `剛才讀到 ${code}，沒有登記。選好獎項後請再掃一次` });
      return;
    }
    queue.current = queue.current.then(() => register({ name: current, code }, mode === 'manual'));
  };

  const changeMode = (m: typeof mode | null) => {
    if (!m) return;
    setMode(m);
    if (m === 'manual' && !people) {
      api.get<CheckinPerson[]>(`${checkinUrl}/people`).then(setPeople, e => notify(errorMessage(e, '無法載入名單'), 'error'));
    }
  };

  const remove = async (p: PrizeRow) => {
    try {
      if (p.claimedAt !== null) {
        const roster = await api.get<EventRoster>(`/events/${encodeURIComponent(event.id)}/roster`);
        const pass = roster.people.find(x => x.empNo === p.winner)?.passes[stationId];
        if (pass) await api.post(`${checkinUrl}/void`, { scanId: pass.id } satisfies VoidRequest);
      }
      await api.del(`${stationUrl}/winners/${encodeURIComponent(p.winner!)}`);
      notify(`已撤銷 ${p.winnerName ?? p.winner} 的「${p.name}」`, 'info');
      setMessage(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return;
      notify(errorMessage(e), 'error');
    }
    refresh();
  };

  return (
    <Box sx={{ minHeight: '100%' }}>
      <AppBar position="sticky" sx={{ top: 'env(safe-area-inset-top, 0px)', bgcolor: BAR, backgroundImage: 'none' }}>
        <Toolbar sx={{ gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="caption" noWrap sx={{ opacity: 0.85, display: 'block' }}>{event.name}｜{stationName}</Typography>
            <Typography variant="h6" noWrap sx={{ fontWeight: 700 }}>登記得獎人</Typography>
          </Box>
          <Chip size="small" label={claimNow ? '登記並領獎' : '不是領獎'} sx={{ bgcolor: 'rgba(255,255,255,.2)', color: 'inherit', fontWeight: 700 }} />
          <Tooltip title="回獎項分頁">
            <IconButton color="inherit" onClick={() => navigate(`/admin/events/${encodeURIComponent(event.id)}?tab=prizes`)}><ArrowBackIcon /></IconButton>
          </Tooltip>
        </Toolbar>
        {sending > 0 && <LinearProgress color="inherit" aria-label="登記中" sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 }} />}
      </AppBar>

      {/* 寬螢幕把獎項固定在左邊：掃描時畫面會捲到輸入欄位，放在上面會被標題列蓋住，換獎項前得先捲回去 */}
      <Container maxWidth="lg" sx={{ py: 2, display: { md: 'grid' }, gridTemplateColumns: '300px minmax(0, 1fr)', columnGap: 3, alignItems: 'start' }}>
        <Box sx={{ position: { md: 'sticky' }, top: 80, maxHeight: { md: 'calc(100vh - 96px)' }, overflowY: { md: 'auto' } }}>
          <Typography sx={{ fontWeight: 700, mb: 1 }}>1. 選擇獎項</Typography>
          {/* 游標留在掃描欄位：移開後立刻掃描會漏掉前幾個字，可能變成別人的工號 */}
          <Box role="group" aria-label="選擇獎項" onMouseDown={e => e.preventDefault()}
            sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(auto-fill, minmax(170px, 1fr))', md: '1fr 1fr' }, gap: 1, mb: 2 }}>
            {groups.map(g => (
              <Button key={g.name} variant={g.name === current ? 'contained' : 'outlined'} aria-pressed={g.name === current}
                onClick={() => { setCurrent(g.name); setMessage(null); }}
                sx={{
                  flexDirection: 'column', py: 1, borderColor: BAR, color: BAR, overflowWrap: 'anywhere',
                  '&.MuiButton-contained': { bgcolor: BAR, color: '#fff' },
                }}>
                <Box component="span" sx={{ fontSize: 18, fontWeight: 700 }}>{g.name}</Box>
                <Box component="span">{g.assigned} / {g.quota}{g.assigned >= g.quota ? '　額滿' : ''}</Box>
              </Button>
            ))}
          </Box>
          {!groups.length && <Alert severity="info" sx={{ mb: 2 }}>還沒有獎項。請先到獎項分頁新增獎項並設定名額。</Alert>}
        </Box>

        <Box>
          <Typography sx={{ fontWeight: 700, mb: 1 }}>2. 掃描或輸入得獎人的工號</Typography>
          {group && (
            <Paper variant="outlined" sx={{ p: 2, mb: 2, borderColor: BAR, borderWidth: 2, textAlign: 'center' }}>
              <Typography sx={{ fontSize: { xs: 34, sm: 52 }, fontWeight: 900, lineHeight: 1.2, color: BAR, overflowWrap: 'anywhere' }}>{group.name}</Typography>
              <Typography sx={{ fontSize: { xs: 20, sm: 26 }, fontWeight: 700 }}>
                已登記 {group.assigned} / {group.quota}{group.assigned >= group.quota && '，已額滿'}
              </Typography>
              {/* 跟獎項按鈕一樣，點了之後游標留在掃描欄位 */}
              <Button role="checkbox" aria-checked={claimNow} startIcon={claimNow ? <CheckBoxIcon /> : <CheckBoxOutlineBlankIcon />}
                onMouseDown={e => e.preventDefault()} onClick={toggleOnSite} sx={{ mt: 0.5, color: BAR, fontSize: 16 }}>
                當場發獎，登記後直接記成已領獎
              </Button>
            </Paper>
          )}
          {message && (
            <Box role="alert" sx={{ bgcolor: LOOK[message.kind].bg, color: LOOK[message.kind].fg, borderRadius: 1, p: 2, mb: 2, textAlign: 'center' }}>
              <Typography sx={{ fontSize: { xs: 22, sm: 28 }, fontWeight: 700 }}>{message.title}</Typography>
              {message.person && <Typography sx={{ fontSize: { xs: 40, sm: 56 }, fontWeight: 800, lineHeight: 1.2 }}>{message.person}</Typography>}
              <Typography sx={{ fontSize: 18, overflowWrap: 'anywhere' }}>{message.detail}</Typography>
            </Box>
          )}
          <ToggleButtonGroup exclusive fullWidth value={mode} onChange={(_, m: typeof mode | null) => changeMode(m)} sx={{ mb: 2 }}>
            <ToggleButton value="scanner"><KeyboardIcon sx={{ mr: 1 }} />掃描槍或輸入工號</ToggleButton>
            <ToggleButton value="manual"><PersonSearchIcon sx={{ mr: 1 }} />用姓名找</ToggleButton>
          </ToggleButtonGroup>
          {mode === 'scanner' ? <ScannerPanel onCode={onCode} /> : <ManualPanel people={people} onCode={onCode} />}

          {group && (
            <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
              <Typography sx={{ fontWeight: 700, mb: 1 }}>「{group.name}」的得獎人</Typography>
              {!winners.length && <Typography variant="body2" color="text.secondary">還沒有登記</Typography>}
              <Stack divider={<Box sx={{ borderTop: 1, borderColor: 'divider' }} />}>
                {winners.map(p => (
                  <Stack key={p.no} direction="row" spacing={1} sx={{ alignItems: 'center', py: 0.5 }}>
                    <Typography color="text.secondary" sx={{ width: 72, flexShrink: 0 }}>第 {p.no} 項</Typography>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography component="span" sx={{ fontWeight: 700 }}>{p.winnerName ?? '（查無姓名）'}</Typography>
                      <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>{p.winner}　{p.winnerDept}</Typography>
                    </Box>
                    {p.claimedAt !== null && <Chip size="small" color="success" label="已領" />}
                    <Button size="small" color="error" onClick={() => setUndo(p)}>撤銷</Button>
                  </Stack>
                ))}
              </Stack>
            </Paper>
          )}
        </Box>
      </Container>

      <ConfirmDialog
        open={!!undo}
        title="撤銷得獎登記"
        body={undo && `要撤銷 ${undo.winnerName ?? ''}（${undo.winner}）的「${undo.name}」嗎？${undo.claimedAt !== null ? '這個人已經領獎，領獎紀錄會一起撤銷。' : ''}撤銷後會從看板上消失，名額可以再登記給別人。`}
        confirmText="撤銷"
        danger
        onClose={() => setUndo(null)}
        onConfirm={() => { if (undo) void remove(undo); }}
      />
    </Box>
  );
}
