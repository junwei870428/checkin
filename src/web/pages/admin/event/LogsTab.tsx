import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import {
  Alert,
  Button,
  Chip,
  FormControlLabel,
  InputAdornment,
  Paper,
  Stack,
  Switch,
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
import { AUDIT_LABELS, type EventLogEntry } from '../../../../shared/audit';
import { api, ApiError } from '../../../api';
import { Loading } from '../../../components/Loading';
import { DESKTOP } from '../../../desktop';
import { fmtTime } from '../../../format';
import type { EventTabProps } from '../EventDetailPage';

const MAX_ROWS = 300;

type Kind = 'all' | EventLogEntry['kind'];

const KIND: Record<EventLogEntry['kind'], { label: string; color: 'success' | 'error' | 'default' }> = {
  scan: { label: '刷卡', color: 'success' },
  void: { label: '撤銷', color: 'error' },
  op: { label: '後台操作', color: 'default' },
};

/** 紀錄的內容欄：刷卡與撤銷寫關卡與獎項，後台操作寫動作與對象 */
function detail(x: EventLogEntry) {
  if (x.kind === 'op') return `${AUDIT_LABELS[x.action!] ?? x.action}${x.target ? `：${x.target}` : ''}`;
  const prize = x.prize ? `，第 ${x.prize.no} 項${x.prize.name ? ` ${x.prize.name}` : ''}` : '';
  return `${x.station}${prize}${x.manual ? '（手動）' : ''}`;
}

export default function LogsTab({ event }: EventTabProps) {
  const [logs, setLogs] = useState<EventLogEntry[] | null>(null);
  const [error, setError] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [rehearsal, setRehearsal] = useState(false);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setLogs(await api.get<EventLogEntry[]>(`/events/${encodeURIComponent(event.id)}/logs`));
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '無法載入紀錄，請稍後再試');
    } finally {
      setBusy(false);
    }
  }, [event.id]);

  useEffect(() => { void load(); }, [load]);

  const rows = useMemo(() => {
    if (!logs) return [];
    const k = q.trim().toLowerCase();
    return logs.filter(x => {
      if (kind !== 'all' && x.kind !== kind) return false;
      if (x.rehearsal && !rehearsal) return false;
      if (!k) return true;
      return [x.person?.empNo, x.person?.name, x.person?.dept, x.actor, detail(x)].some(v => v?.toLowerCase().includes(k));
    });
  }, [logs, kind, rehearsal, q]);

  if (!logs) return error ? <Alert severity="error">{error}</Alert> : <Loading />;

  return (
    <>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { md: 'center' } }}>
        <ToggleButtonGroup size="small" exclusive value={kind} onChange={(_, v: Kind | null) => v && setKind(v)}>
          <ToggleButton value="all">全部</ToggleButton>
          <ToggleButton value="scan">刷卡</ToggleButton>
          <ToggleButton value="void">撤銷</ToggleButton>
          <ToggleButton value="op">後台操作</ToggleButton>
        </ToggleButtonGroup>
        <TextField
          size="small"
          placeholder="搜尋工號、姓名、部門、操作者、內容"
          value={q}
          onChange={e => setQ(e.target.value)}
          sx={{ flex: 1 }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> } }}
        />
        <FormControlLabel control={<Switch checked={rehearsal} onChange={e => setRehearsal(e.target.checked)} />} label="顯示演練紀錄" />
        <Button startIcon={<RefreshIcon />} onClick={() => void load()} disabled={busy}>重新整理</Button>
      </Stack>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        共 {rows.length} 筆，新的在上面{rows.length > MAX_ROWS ? `，畫面只顯示前 ${MAX_ROWS} 筆，請用搜尋縮小範圍` : ''}
      </Typography>
      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>時間</TableCell>
              <TableCell>類型</TableCell>
              <TableCell>人員</TableCell>
              <TableCell>內容</TableCell>
              <TableCell>操作者</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.slice(0, MAX_ROWS).map(x => (
              <TableRow key={x.id} hover>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{new Date(x.at).getMonth() + 1}/{new Date(x.at).getDate()} {fmtTime(x.at)}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  <Chip size="small" variant={x.kind === 'op' ? 'outlined' : 'filled'} color={KIND[x.kind].color} label={KIND[x.kind].label} />
                  {x.kind === 'scan' && x.voided && <Chip size="small" color="error" variant="outlined" label="已撤銷" sx={{ ml: 0.5 }} />}
                  {x.rehearsal && <Chip size="small" color="warning" variant="outlined" label="演練" sx={{ ml: 0.5 }} />}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{x.person ? `${x.person.name}（${x.person.empNo}）${x.person.dept}` : ''}</TableCell>
                <TableCell>{detail(x)}</TableCell>
                <TableCell>{x.actor}</TableCell>
              </TableRow>
            ))}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={5}>沒有符合條件的紀錄</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        刷卡紀錄只含成功登記的；重複刷、已領過獎等被擋下的刷卡不會留下紀錄。後台操作包含改設定、改獎項{!DESKTOP && '、產生帳號、識別證登入'}等。
      </Typography>
    </>
  );
}
