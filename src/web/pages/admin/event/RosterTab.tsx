import DownloadIcon from '@mui/icons-material/Download';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import PersonAddIcon from '@mui/icons-material/PersonAdd';
import PrintIcon from '@mui/icons-material/Print';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputAdornment,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EMP_MAX_LEN, type EmployeeData } from '../../../../shared/employees';
import type { VoidRequest } from '../../../../shared/checkin';
import { ROSTER_FORMER_TEXT, rosterActor, type EventRoster, type RosterPass, type RosterPerson } from '../../../../shared/reports';
import { api, ApiError } from '../../../api';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { Loading } from '../../../components/Loading';
import { useNotify } from '../../../components/notify';
import { downloadRoster, VOID_COLUMNS, voidRows } from '../../../export';
import { downloadPaperSheet } from '../../../paperSheetDownload';
import { fmtDT } from '../../../format';
import type { EventTabProps } from '../EventDetailPage';

const MAX_ROWS = 300;

type Filter = 'all' | 'passed' | 'pending';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

function AddMemberDialog({ membersUrl, onClose, onAdded }: {
  membersUrl: string;
  onClose: () => void;
  onAdded: (e: EmployeeData) => void;
}) {
  const [empNo, setEmpNo] = useState('');
  const [found, setFound] = useState<EmployeeData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      if (!found) {
        setFound(await api.get<EmployeeData>(`${membersUrl}/lookup?empNo=${encodeURIComponent(empNo.trim())}`));
      } else {
        const e = await api.post<EmployeeData>(`${membersUrl}/add`, { empNo: found.empNo });
        onClose();
        onAdded(e);
      }
    } catch (e) {
      setError(message(e, '操作失敗，請稍後再試'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>臨時加入人員</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <TextField
            label="工號"
            autoFocus
            value={empNo}
            onChange={e => {
              setEmpNo(e.target.value);
              setFound(null);
              setError('');
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !found && empNo.trim() && !busy) void submit();
            }}
            helperText="輸入識別證上的工號。加入後，這位員工就可以在這場活動報到"
            slotProps={{ htmlInput: { maxLength: EMP_MAX_LEN.empNo, readOnly: busy } }}
          />
          {found && (
            <Alert severity="info">
              請確認是這位員工：<b>{found.name}</b>（{found.empNo}），{found.plant}／{found.dept}
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" disabled={!empNo.trim() || busy} onClick={() => void submit()}>
          {found ? '確認加入' : '查詢'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default function RosterTab({ event, reload }: EventTabProps) {
  const notify = useNotify();
  const membersUrl = `/events/${encodeURIComponent(event.id)}/members`;
  const [adding, setAdding] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<RosterPerson | null>(null);
  const [voidTarget, setVoidTarget] = useState<{ person: RosterPerson; pass: RosterPass } | null>(null);
  const [roster, setRoster] = useState<EventRoster | null>(null);
  const [error, setError] = useState('');
  const [stationId, setStationId] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<'' | 'reload' | 'export' | 'paper'>('');

  const load = useCallback(async () => {
    const r = await api.get<EventRoster>(`/events/${encodeURIComponent(event.id)}/roster`);
    setRoster(r);
    setError('');
    return r;
  }, [event.id]);

  useEffect(() => {
    load().catch(e => setError(message(e, '無法載入名單，請稍後再試')));
  }, [load]);

  const station = roster?.stations.find(s => s.id === stationId) ?? roster?.stations[0];
  const rows = useMemo(() => {
    if (!roster || !station) return [];
    const k = q.trim().toLowerCase();
    return roster.people.filter(p => {
      const passed = !!p.passes[station.id];
      if ((filter === 'passed' && !passed) || (filter === 'pending' && passed)) return false;
      return !k || [p.name, p.empNo, p.dept, p.plant].some(v => v.toLowerCase().includes(k));
    });
  }, [roster, station, filter, q]);

  const run = (kind: 'reload' | 'export' | 'paper') => {
    setBusy(kind);
    load()
      .then(async r => {
        if (kind === 'export') downloadRoster(event.name, r);
        if (kind === 'paper') await downloadPaperSheet(event, r);
      })
      .catch(e => notify(message(e, kind === 'reload' ? '無法載入名單，請稍後再試' : '匯出失敗，請稍後再試'), 'error'))
      .finally(() => setBusy(''));
  };

  const membersChanged = (text: string) => {
    notify(text, 'success');
    run('reload');
    reload();
  };

  const remove = (p: RosterPerson) => {
    api.del(`${membersUrl}/${encodeURIComponent(p.empNo)}`)
      .then(() => membersChanged(`已移除 ${p.name}`))
      .catch(e => notify(message(e, '移除失敗，請稍後再試'), 'error'));
  };

  const voidPass = ({ person, pass }: { person: RosterPerson; pass: RosterPass }) => {
    const body: VoidRequest = { scanId: pass.id };
    api.post(`/events/${encodeURIComponent(event.id)}/checkin/void`, body)
      .then(() => membersChanged(`已撤銷 ${person.name} 的${station?.name ?? ''}紀錄`))
      .catch(e => {
        notify(message(e, '撤銷失敗，請稍後再試'), 'error');
        run('reload');
      });
  };

  if (!roster) return error ? <Alert severity="error">{error}</Alert> : <Loading />;

  const showPlant = new Set(roster.people.map(p => p.plant)).size > 1;
  const voidOthers = voidTarget && station?.kind === 'checkin'
    ? roster.stations.filter(s => s.id !== station.id && voidTarget.person.passes[s.id]).map(s => `「${s.name}」`).join('、')
    : '';

  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { md: 'center' } }}>
        <FormControl size="small" sx={{ minWidth: 160 }}>
          <InputLabel id="roster-station-label">關卡</InputLabel>
          <Select labelId="roster-station-label" label="關卡" value={station?.id ?? ''} onChange={e => setStationId(e.target.value)}>
            {roster.stations.map(s => <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}
          </Select>
        </FormControl>
        <ToggleButtonGroup size="small" exclusive value={filter} onChange={(_, v: Filter | null) => v && setFilter(v)}>
          <ToggleButton value="all">全部</ToggleButton>
          <ToggleButton value="passed">已通過</ToggleButton>
          <ToggleButton value="pending">未通過</ToggleButton>
        </ToggleButtonGroup>
        <TextField
          size="small"
          placeholder="搜尋姓名、工號、部門、廠別"
          value={q}
          onChange={e => setQ(e.target.value)}
          sx={{ flex: 1 }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> } }}
        />
        <Stack direction="row" spacing={1}>
          {event.scope.type !== 'all' && (
            <Button startIcon={<PersonAddIcon />} onClick={() => setAdding(true)} disabled={!!busy}>臨時加入人員</Button>
          )}
          <Button startIcon={<RefreshIcon />} onClick={() => run('reload')} disabled={!!busy}>重新整理</Button>
          <Button variant="outlined" startIcon={<DownloadIcon />} onClick={() => run('export')} disabled={!!busy}>
            {busy === 'export' ? '匯出中…' : '匯出 Excel'}
          </Button>
          <Button variant="outlined" startIcon={<PrintIcon />} onClick={() => run('paper')} disabled={!!busy}>
            {busy === 'paper' ? '產生中…' : '紙本簽到表'}
          </Button>
        </Stack>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        共 {rows.length} 人{rows.length > MAX_ROWS ? `，畫面只顯示前 ${MAX_ROWS} 筆，完整資料請匯出 Excel` : ''}
      </Typography>
      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>工號</TableCell>
              <TableCell>姓名</TableCell>
              <TableCell>部門</TableCell>
              {showPlant && <TableCell>廠別</TableCell>}
              <TableCell>狀態</TableCell>
              <TableCell>時間</TableCell>
              <TableCell>處理帳號</TableCell>
              <TableCell align="right">操作</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.slice(0, MAX_ROWS).map(p => {
              const x = station ? p.passes[station.id] : undefined;
              return (
                <TableRow key={p.empNo} hover>
                  <TableCell>{p.empNo}</TableCell>
                  <TableCell>
                    {p.name}
                    {p.adhoc && (
                      <Chip size="small" color="warning" variant="outlined" label="臨時加入" sx={{ ml: 1 }} onDelete={p.former ? undefined : () => setRemoveTarget(p)} />
                    )}
                    {p.former && <Chip size="small" variant="outlined" label={ROSTER_FORMER_TEXT[p.former]} sx={{ ml: 1 }} />}
                  </TableCell>
                  <TableCell>{p.dept}</TableCell>
                  {showPlant && <TableCell>{p.plant}</TableCell>}
                  <TableCell>
                    {x
                      ? <Chip size="small" color="success" label={`${x.prize ? `已領第 ${x.prize} 項` : '已通過'}${x.manual ? '（手動）' : ''}`} />
                      : <Chip size="small" variant="outlined" label="未通過" />}
                  </TableCell>
                  <TableCell>{x ? fmtDT(x.at) : ''}</TableCell>
                  <TableCell>{x ? rosterActor(x) : ''}</TableCell>
                  <TableCell align="right">
                    {x && <Button size="small" color="error" disabled={!!busy} onClick={() => setVoidTarget({ person: p, pass: x })}>撤銷</Button>}
                  </TableCell>
                </TableRow>
              );
            })}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={showPlant ? 8 : 7}>沒有符合條件的人員</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        只含正式紀錄。有紀錄的人之後停用或移出名單，仍會留在名單與匯出裡，並標示「已停用」或「不在目前名單」。匯出的檔案包含「統計」、「撤銷紀錄」工作表與每個關卡的完整名單。紙本簽到表是斷網時的備援，建議活動前印好，每個報到櫃台一份。
      </Typography>

      <Accordion variant="outlined" disableGutters sx={{ mt: 2 }}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Typography sx={{ fontWeight: 700 }}>撤銷紀錄（{roster.voids.length} 筆）</Typography>
        </AccordionSummary>
        <AccordionDetails>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            被撤銷的正式紀錄，依撤銷時間排列。後台帳號列出登入帳號與名稱，報到帳號列出帳號與使用人。
          </Typography>
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {VOID_COLUMNS.map(h => <TableCell key={h} sx={{ whiteSpace: 'nowrap' }}>{h}</TableCell>)}
                </TableRow>
              </TableHead>
              <TableBody>
                {voidRows(roster).map((row, i) => (
                  <TableRow key={i} hover>
                    {row.map((v, j) => <TableCell key={j} sx={{ whiteSpace: 'nowrap' }}>{v}</TableCell>)}
                  </TableRow>
                ))}
                {roster.voids.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={VOID_COLUMNS.length}>沒有撤銷紀錄</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </AccordionDetails>
      </Accordion>

      {adding && (
        <AddMemberDialog membersUrl={membersUrl} onClose={() => setAdding(false)} onAdded={e => membersChanged(`已加入 ${e.name}`)} />
      )}

      <ConfirmDialog
        open={!!removeTarget}
        title="移除臨時加入人員"
        body={`移除後 ${removeTarget?.name ?? ''}（${removeTarget?.empNo ?? ''}）不在這場活動的名單內，不能再報到。已經有紀錄的話，人會留在名單上並標示「不在目前名單」，照樣計入人數；要扣掉請撤銷他的紀錄。`}
        confirmText="移除"
        danger
        onClose={() => setRemoveTarget(null)}
        onConfirm={() => removeTarget && remove(removeTarget)}
      />

      <ConfirmDialog
        open={!!voidTarget}
        title="撤銷紀錄"
        body={(
          <>
            {`撤銷 ${voidTarget?.person.name ?? ''}（${voidTarget?.person.empNo ?? ''}）的${station?.name ?? ''}紀錄？撤銷後這筆不再計入人數，會列在撤銷紀錄裡，這個人${voidTarget?.person.former ? `${ROSTER_FORMER_TEXT[voidTarget.person.former]}，不能重新刷` : '可以重新刷'}。`}
            {voidOthers && <Alert severity="warning" sx={{ mt: 2 }}>{`這個人還有${voidOthers}的紀錄，不會一起撤銷。需要的話，請切到該關卡撤銷。`}</Alert>}
          </>
        )}
        confirmText="撤銷"
        danger
        onClose={() => setVoidTarget(null)}
        onConfirm={() => voidTarget && voidPass(voidTarget)}
      />
    </>
  );
}
