import AdminPanelSettingsIcon from '@mui/icons-material/AdminPanelSettings';
import BadgeIcon from '@mui/icons-material/Badge';
import QrCodeScannerIcon from '@mui/icons-material/QrCodeScanner';
import { Alert, Box, Button, Container, Divider, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { parseEmpNo } from '../../shared/employees';
import type { BadgeEventChoice, BadgeLoginBody, BadgeLoginResponse } from '../../shared/types';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { queuedOnDevice } from '../components/checkin/offlineStorage';
import { Loading } from '../components/Loading';
import { fmtDT } from '../format';
import { parseStaffHash, parseStaffQr } from '../staffQr';
import { PasskeyLogin } from './PasskeyLogin';

const CameraPanel = lazy(() => import('../components/checkin/CameraPanel').then(m => ({ default: m.CameraPanel })));

export default function LoginPage() {
  const { refresh, notice } = useAuth();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [qr] = useState(() => parseStaffHash(hash));
  const qrStarted = useRef(false);
  const [tab, setTab] = useState(0);
  const [acc, setAcc] = useState(qr?.account ?? '');
  const [pin, setPin] = useState('');
  const [scanning, setScanning] = useState(false);
  const [choose, setChoose] = useState<{ empNo: string; events: BadgeEventChoice[] } | null>(null);
  const [user, setUser] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [queued] = useState(queuedOnDevice);

  const submit = async (e: FormEvent | undefined, path: string, body: unknown) => {
    e?.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const r = await api.post<BadgeLoginResponse>(path, body);
      if ('choose' in r) {
        setChoose({ empNo: (body as BadgeLoginBody).empNo, events: r.choose });
        return;
      }
      await refresh();
      if (qr) navigate('/login', { replace: true });
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : '登入失敗，請稍後再試');
    } finally {
      setBusy(false);
    }
  };

  const onScan = (text: string) => {
    const c = parseStaffQr(text);
    const empNo = parseEmpNo(text);
    if (c) {
      setScanning(false);
      setAcc(c.account);
      void submit(undefined, '/auth/staff-login', c);
    } else if (empNo) {
      setScanning(false);
      void submit(undefined, '/auth/badge-login', { empNo } satisfies BadgeLoginBody);
    } else {
      setErr('看不懂這個 QR code，請掃描識別證或帳號單上的 QR code');
    }
  };

  useEffect(() => {
    if (!qr || qrStarted.current) return;
    qrStarted.current = true;
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    void submit(undefined, '/auth/staff-login', qr);
  }, [qr]);

  return (
    <Container maxWidth="sm" sx={{ py: { xs: 3, sm: 6 } }}>
      <Stack direction="row" spacing={1.5} sx={{ mb: 3, alignItems: 'center' }}>
        <Box sx={{ width: 48, height: 48, borderRadius: 2, bgcolor: 'primary.main', color: 'primary.contrastText', display: 'grid', placeItems: 'center' }}>
          <QrCodeScannerIcon />
        </Box>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 700 }}>活動報到系統</Typography>
          <Typography variant="body2" color="text.secondary">春酒、聖誕晚會等公司活動的報到與領取管理</Typography>
        </Box>
      </Stack>

      {notice && <Alert severity="warning" sx={{ mb: 2 }}>{notice}</Alert>}
      {queued > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}>這台裝置還有 {queued} 筆報到紀錄沒有上傳，請用原本的帳號登入後回到掃描畫面</Alert>
      )}

      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Tabs value={tab} onChange={(_, v: number) => { setTab(v); setErr(''); }} variant="fullWidth">
          <Tab icon={<BadgeIcon />} iconPosition="start" label="報到人員" />
          <Tab icon={<AdminPanelSettingsIcon />} iconPosition="start" label="管理後台" />
        </Tabs>
        <Divider />
        <Box sx={{ p: 3 }}>
          {tab === 0 ? (
            <form onSubmit={e => submit(e, '/auth/staff-login', { account: acc.trim(), pin })}>
              <Stack spacing={2}>
                <TextField label="報到帳號" value={acc} onChange={e => setAcc(e.target.value)} placeholder="例如 XMAS-01"
                  autoComplete="off" slotProps={{ htmlInput: { autoCapitalize: 'characters', maxLength: 32 } }} />
                <TextField label="PIN 碼" value={pin} type="password"
                  onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  slotProps={{ htmlInput: { inputMode: 'numeric' } }} />
                {err && <Alert severity="error">{err}</Alert>}
                <Button type="submit" variant="contained" size="large" disabled={!acc.trim() || pin.length !== 6 || busy}>登入報到</Button>
                <Divider>或</Divider>
                {choose ? (
                  <Stack spacing={1}>
                    <Typography variant="body2">你是好幾場活動的工作人員，請選擇要登入的活動</Typography>
                    {choose.events.map(ev => (
                      <Button key={ev.eventId} variant="outlined" disabled={busy} sx={{ justifyContent: 'flex-start', textAlign: 'left' }}
                        onClick={() => submit(undefined, '/auth/badge-login', { empNo: choose.empNo, eventId: ev.eventId } satisfies BadgeLoginBody)}>
                        <Box>
                          <Box sx={{ fontWeight: 700 }}>{ev.eventName}</Box>
                          <Box sx={{ typography: 'body2', color: 'text.secondary' }}>{fmtDT(ev.startAt)} – {fmtDT(ev.endAt)}</Box>
                        </Box>
                      </Button>
                    ))}
                    <Button disabled={busy} onClick={() => { setChoose(null); setErr(''); }}>取消</Button>
                  </Stack>
                ) : scanning ? (
                  <>
                    <Suspense fallback={<Loading />}><CameraPanel onCode={onScan} /></Suspense>
                    <Button onClick={() => { setScanning(false); setErr(''); }}>取消掃描</Button>
                  </>
                ) : (
                  <Button variant="outlined" size="large" startIcon={<QrCodeScannerIcon />} disabled={busy} onClick={() => { setScanning(true); setErr(''); }}>
                    掃描 QR code 登入
                  </Button>
                )}
              </Stack>
            </form>
          ) : (
            <form onSubmit={e => submit(e, '/auth/admin-login', { username: user.trim(), password: pw })}>
              <Stack spacing={2}>
                <TextField label="帳號" value={user} onChange={e => setUser(e.target.value)} autoComplete="username" />
                <TextField label="密碼" value={pw} onChange={e => setPw(e.target.value)} type="password" autoComplete="current-password" />
                {err && <Alert severity="error">{err}</Alert>}
                <Button type="submit" variant="contained" size="large" disabled={!user.trim() || !pw || busy}>登入後台</Button>
                <PasskeyLogin />
              </Stack>
            </form>
          )}
        </Box>
      </Paper>
    </Container>
  );
}
