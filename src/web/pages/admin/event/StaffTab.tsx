import GroupAddIcon from '@mui/icons-material/GroupAdd';
import PrintIcon from '@mui/icons-material/Print';
import RefreshIcon from '@mui/icons-material/Refresh';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, GlobalStyles, Paper, Stack, Switch, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { encode } from 'uqr';
import { eventPhase, STAFF_GRACE_HOURS, STAFF_GRACE_MS, type EventDetail } from '../../../../shared/event';
import { HOLDER_MAX, parseHolder, STAFF_BATCH_MAX, type StaffAccount, type StaffAction, type StaffLastSeen, type StaffSecret } from '../../../../shared/events-admin';
import { api, ApiError } from '../../../api';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { Loading } from '../../../components/Loading';
import { useNotify } from '../../../components/notify';
import { fmtAgo, fmtDT, fmtTime } from '../../../format';
import { staffLoginUrl } from '../../../staffQr';
import type { EventTabProps } from '../EventDetailPage';

const REFRESH_MS = 60_000;
const STALE_MS = 5 * 60_000;

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : '操作失敗，請稍後再試');
const badgeHint = (event: EventDetail) => (event.badgeLogin ? '填工號的人可以直接掃自己的識別證登入。' : '');

export default function StaffTab({ event, reload }: EventTabProps) {
  const notify = useNotify();
  const [list, setList] = useState<StaffAccount[] | null>(null);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [names, setNames] = useState('');
  const [renameTarget, setRenameTarget] = useState<StaffAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState<StaffSecret[] | null>(null);
  const [resetTarget, setResetTarget] = useState<StaffAccount | null>(null);
  const ended = eventPhase(event, Date.now()) === 'ended';
  const base = `/events/${encodeURIComponent(event.id)}/staff`;

  const load = useCallback(() => {
    api.get<StaffAccount[]>(base).then(l => { setList(l); setUpdatedAt(Date.now()); }).catch(e => notify(errMsg(e), 'error'));
  }, [base, notify]);
  useEffect(() => {
    load();
    const refresh = () => { if (document.visibilityState === 'visible') load(); };
    const t = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  const holders = names.split('\n').map(s => s.trim()).filter(Boolean);
  const tooLong = holders.find(h => h.length > HOLDER_MAX);
  const namesError = holders.length > STAFF_BATCH_MAX ? `一次最多 ${STAFF_BATCH_MAX} 位`
    : tooLong ? `「${tooLong.slice(0, 8)}…」超過 ${HOLDER_MAX} 字` : '';
  const namesValid = holders.length > 0 && !namesError;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const generate = () => run(async () => {
    const r = await api.post<StaffSecret[]>(base, { holders });
    setBatch(r);
    setNames('');
    notify(`已產生 ${r.length} 組報到帳號`, 'success');
    load();
  });

  const resetPin = (s: StaffAccount) => run(async () => {
    const r = await api.post<StaffSecret>(`/staff/${encodeURIComponent(s.id)}/reset-pin`);
    setBatch([r]);
    notify(`${r.account} 的 PIN 碼已重設`, 'success');
    load();
  });

  const patch = (s: StaffAccount, action: StaffAction) => run(async () => {
    const r = await api.patch<StaffAccount>(`/staff/${encodeURIComponent(s.id)}`, { action });
    setList(l => l?.map(x => (x.id === r.id ? r : x)) ?? null);
  });

  const rename = (s: StaffAccount, holder: string) => run(async () => {
    const r = await api.patch<StaffAccount>(`/staff/${encodeURIComponent(s.id)}`, { holder });
    setList(l => l?.map(x => (x.id === r.id ? r : x)) ?? null);
    setRenameTarget(null);
    notify(`${r.account} 的使用人已改為 ${r.holder}`, 'success');
  });

  const toggleBadgeLogin = (on: boolean) => run(async () => {
    try {
      await api.post(`/events/${encodeURIComponent(event.id)}/badge-login`, { on, version: event.version });
      notify(on ? '已開放識別證登入' : '已關閉識別證登入', 'success');
    } finally {
      reload();
    }
  });

  const now = Date.now();
  const expired = now >= event.endAt + STAFF_GRACE_MS;
  return (
    <>
      <Alert severity="info" sx={{ mb: 2 }}>
        報到人員帳號只能登入這場活動。{fmtDT(event.endAt)} 活動結束後不能再刷新的紀錄，{STAFF_GRACE_HOURS} 小時內還可以登入上傳離線紀錄，之後帳號自動失效。連續輸錯 PIN 碼 5 次會鎖定 15 分鐘。
        PIN 碼只在產生或重設時顯示一次，請當場列印或抄下。每組帳號都要填使用人工號或姓名，報表會記下每筆報到是誰刷的。
      </Alert>
      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
          <Box sx={{ flex: 1 }}>
            <Typography sx={{ fontWeight: 700, mb: 0.5 }}>允許工作人員掃識別證登入</Typography>
            <Typography variant="body2" color="text.secondary">
              關閉後，這場活動只能用帳號加 PIN 碼，或掃帳號單上的 QR code 登入，已經登入的裝置不受影響。
              同一個網路 15 分鐘內掃識別證登入失敗 10 次，會暫停這個網路的識別證登入 15 分鐘。
            </Typography>
          </Box>
          <FormControlLabel
            control={<Switch checked={event.badgeLogin} disabled={expired || busy} onChange={e => void toggleBadgeLogin(e.target.checked)} />}
            label={event.badgeLogin ? '開放' : '關閉'}
          />
        </Stack>
      </Paper>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { sm: 'flex-start' } }}>
        <TextField size="small" multiline minRows={3} maxRows={10} label="使用人工號或姓名（一行一位）" value={names}
          onChange={e => setNames(e.target.value)} disabled={ended} placeholder={'11107017\n李小華'}
          error={!!namesError} helperText={namesError || `${badgeHint(event)}每位產生一組帳號，一次最多 ${STAFF_BATCH_MAX} 位`}
          sx={{ width: { sm: 280 } }} />
        <Button variant="contained" startIcon={<GroupAddIcon />} onClick={generate} disabled={ended || !namesValid || busy}>
          {holders.length ? `產生 ${holders.length} 組帳號` : '產生帳號'}
        </Button>
        {ended && <Box sx={{ color: 'text.secondary', typography: 'body2' }}>活動已結束，不能再產生帳號。</Box>}
      </Stack>

      {list && (
        <Stack direction="row" spacing={1} sx={{ mb: 1, alignItems: 'center', justifyContent: 'flex-end' }}>
          <Typography variant="body2" color="text.secondary">最後更新 {fmtTime(updatedAt)}</Typography>
          <Button size="small" startIcon={<RefreshIcon />} onClick={load}>重新整理</Button>
        </Stack>
      )}
      {!list ? <Loading /> : (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow><TableCell>帳號</TableCell><TableCell>使用人</TableCell><TableCell>狀態</TableCell><TableCell>最後連線</TableCell><TableCell align="right">操作</TableCell></TableRow>
            </TableHead>
            <TableBody>
              {list.map(s => {
                const locked = s.lockUntil > now;
                return (
                  <TableRow key={s.id} hover>
                    <TableCell sx={{ fontWeight: 600 }}>{s.account}</TableCell>
                    <TableCell>
                      {s.holder || <Chip size="small" color="warning" variant="outlined" label="未填" />}
                      {s.empNo && <Box sx={{ typography: 'caption', color: 'text.secondary' }}>工號 {s.empNo}</Box>}
                    </TableCell>
                    <TableCell>
                      {expired ? <Chip size="small" label="已失效" />
                        : s.disabled ? <Chip size="small" variant="outlined" label="已停用" />
                        : locked ? <Chip size="small" color="warning" label={`鎖定至 ${fmtTime(s.lockUntil)}`} />
                        : ended ? <Chip size="small" variant="outlined" label="只能上傳離線紀錄" />
                        : <Chip size="small" color="success" label="可使用" />}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}><LastSeen seen={s.lastSeen} now={now} /></TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {!expired && locked && <Button size="small" disabled={busy} onClick={() => patch(s, 'unlock')}>解鎖</Button>}
                      {!ended && <Button size="small" disabled={busy} onClick={() => setRenameTarget(s)}>更換使用人</Button>}
                      {!expired && <Button size="small" disabled={busy} onClick={() => setResetTarget(s)}>重設 PIN</Button>}
                      {!expired && (
                        <Button size="small" disabled={busy} color={s.disabled ? 'primary' : 'error'} onClick={() => patch(s, s.disabled ? 'enable' : 'disable')}>
                          {s.disabled ? '啟用' : '停用'}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
              {list.length === 0 && (
                <TableRow><TableCell colSpan={5}>還沒有報到人員帳號。輸入使用人工號或姓名後按「產生帳號」。</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        報到人員開著掃描畫面時會自動回報，這張表每分鐘更新，切到其他分頁時暫停。手機沒有網路時無法回報，所以超過 5 分鐘沒連線（橘色）的手機裡可能還有沒上傳的紀錄，請找使用人確認。
      </Typography>

      <ConfirmDialog open={!!resetTarget} title={`重設 ${resetTarget?.account ?? ''} 的 PIN 碼？`} confirmText="重設 PIN"
        body="舊的 PIN 碼會失效，正在使用這個帳號的裝置會被登出，需要用新的 PIN 碼重新登入。"
        onClose={() => setResetTarget(null)} onConfirm={() => { if (resetTarget) void resetPin(resetTarget); }} />
      {renameTarget && <RenameDialog event={event} target={renameTarget} busy={busy} onClose={() => setRenameTarget(null)} onSave={h => rename(renameTarget, h)} />}
      {batch && <BatchDialog batch={batch} event={event} list={list ?? []} onClose={() => setBatch(null)} />}
    </>
  );
}

function LastSeen({ seen, now }: { seen: StaffLastSeen | null; now: number }) {
  if (!seen) return <Box sx={{ color: 'text.secondary' }}>尚未登入</Box>;
  return (
    <>
      <Box sx={{ color: now - seen.at > STALE_MS ? 'warning.dark' : 'success.main' }}>{fmtAgo(seen.at, now)}・{seen.station ?? '尚未選關卡'}</Box>
      {seen.pending > 0 && <Chip size="small" color="error" label={`還有 ${seen.pending} 筆沒上傳`} sx={{ mt: 0.5, fontWeight: 700 }} />}
    </>
  );
}

const PRINT_STYLES = {
  '.ck-print-slips': { display: 'none' },
  '@media print': {
    'body > *:not(.ck-print-slips)': { display: 'none !important' },
    '.ck-print-slips': { display: 'block !important' },
  },
};

function BatchDialog({ batch, event, list, onClose }: { batch: StaffSecret[]; event: EventDetail; list: StaffAccount[]; onClose: () => void }) {
  const disabled = new Set(list.filter(s => s.disabled).map(s => s.id));
  const printable = batch.filter(s => !disabled.has(s.id));
  return (
    <>
      <Dialog open onClose={onClose} maxWidth="md" fullWidth>
        <DialogTitle>{batch.length > 1 ? `這一批 ${batch.length} 組報到帳號` : `${batch[0].account} 的新 PIN 碼`}</DialogTitle>
        <DialogContent>
          <Alert severity="warning" sx={{ mb: 2 }}>PIN 碼只會顯示這一次，關閉後無法再查看。忘記時請重設 PIN。</Alert>
          {printable.length < batch.length && (
            <Alert severity="info" sx={{ mb: 2 }}>已停用的帳號不會列印，啟用後才能登入。</Alert>
          )}
          <Slips items={batch} event={event} />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>關閉</Button>
          <Button variant="contained" startIcon={<PrintIcon />} disabled={!printable.length} onClick={() => window.print()}>列印這一批</Button>
        </DialogActions>
      </Dialog>
      <GlobalStyles styles={PRINT_STYLES} />
      {createPortal(
        <div className="ck-print-slips" aria-hidden>
          <Slips items={printable} event={event} print />
        </div>,
        document.body,
      )}
    </>
  );
}

function Slips({ items, event, print }: { items: StaffSecret[]; event: EventDetail; print?: boolean }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '12px', ...(print && { color: '#000', bgcolor: '#fff' }) }}>
      {items.map(s => (
        <Box key={s.id} sx={{ border: '1px dashed #8a94a3', borderRadius: '8px', p: 1.5, breakInside: 'avoid' }}>
          <Box sx={{ fontSize: 12, opacity: 0.75 }}>{event.name}</Box>
          <Box sx={{ fontSize: 13, mt: 0.75 }}>帳號</Box>
          <Box sx={{ fontSize: 22, fontWeight: 700 }}>{s.account}</Box>
          <Box sx={{ fontSize: 13, mt: 0.5 }}>使用人：{s.holder || '（未填）'}</Box>
          <Box sx={{ fontSize: 13, mt: 0.5 }}>PIN 碼</Box>
          <Box sx={{ fontSize: 22, fontWeight: 700, letterSpacing: 2, fontVariantNumeric: 'tabular-nums' }}>{s.pin}</Box>
          <Box sx={{ mt: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 }}>
            <LoginQr secret={s} />
            <Box sx={{ fontSize: 13 }}>用手機相機掃描即可登入</Box>
          </Box>
          <Box sx={{ fontSize: 12, mt: 0.75, opacity: 0.75 }}>報到到 {fmtDT(event.endAt)} 為止，之後 {STAFF_GRACE_HOURS} 小時內還可以登入上傳離線紀錄</Box>
        </Box>
      ))}
    </Box>
  );
}

function LoginQr({ secret }: { secret: StaffSecret }) {
  const { data, size } = encode(staffLoginUrl(window.location.origin, secret), { border: 2 });
  const d = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width={104} height={104} shapeRendering="crispEdges" style={{ flexShrink: 0 }}
      role="img" aria-label={`${secret.account} 的登入 QR code`}>
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

function RenameDialog({ event, target, busy, onClose, onSave }: { event: EventDetail; target: StaffAccount; busy: boolean; onClose: () => void; onSave: (holder: string) => void }) {
  const [value, setValue] = useState(target.empNo ?? target.holder);
  const parsed = parseHolder(value);
  const error = typeof parsed === 'string' ? '' : parsed.error;
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>更換 {target.account} 的使用人</DialogTitle>
      <DialogContent>
        <TextField autoFocus fullWidth label="使用人工號或姓名" value={value} onChange={e => setValue(e.target.value)} sx={{ mt: 1 }}
          error={value !== '' && !!error}
          helperText={(value !== '' && error) || `${badgeHint(event)}已經寫入的報到紀錄不會改變，之後的紀錄記新的使用人。`}
          onKeyDown={e => { if (e.key === 'Enter' && typeof parsed === 'string') onSave(parsed); }} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={busy || typeof parsed !== 'string'} onClick={() => typeof parsed === 'string' && onSave(parsed)}>儲存</Button>
      </DialogActions>
    </Dialog>
  );
}
