import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import DownloadIcon from '@mui/icons-material/Download';
import GroupsIcon from '@mui/icons-material/Groups';
import HowToRegIcon from '@mui/icons-material/HowToReg';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import {
  Alert, Box, Button, Chip, IconButton, Menu, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Tooltip, Typography, useMediaQuery,
} from '@mui/material';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { isPrizeMode } from '../../../../shared/event';
import { MAX_PRIZES, PRIZE_NAME_MAX, PRIZE_NO_MAX, type PrizeInput, type PrizeRow } from '../../../../shared/events-admin';
import { api, ApiError } from '../../../api';
import { Loading } from '../../../components/Loading';
import { useNotify } from '../../../components/notify';
import { downloadWorkbook } from '../../../excel';
import { downloadWinners, winnerRows } from '../../../export';
import { fmtDT } from '../../../format';
import type { PrizeSlot } from '../../../prizeGroups';
import { savePrizes, toInputs, type SaveResult } from '../../../prizeSave';
import { parsePrizeFile, prizeTemplate } from '../../../prizeSheet';
import type { EventTabProps } from '../EventDetailPage';
import { BoardLinkButton } from './BoardLinkButton';
import { PrizeSaveBar, reveal } from './PrizeSaveBar';
import { QuotaTable } from './QuotaTable';

/** saved：已儲存的資料，用來顯示得獎人姓名與領取狀態 */
interface DraftPrize extends PrizeSlot {
  key: string;
}

const EMPTY = '還沒有獎項。請按「新增一項」或「匯入 Excel」。';

let seq = 0;
const toDraft = (p: PrizeRow): DraftPrize => ({ key: `p-${++seq}`, no: String(p.no), name: p.name, winner: p.winner ?? '', saved: p });
const newDraft = (no: number, name = ''): DraftPrize => ({ key: `p-${++seq}`, no: String(no), name, winner: '', saved: null });
const fromInput = (p: PrizeInput, saved: PrizeRow[]): DraftPrize => {
  const s = saved.find(x => x.no === p.no) ?? null;
  return { key: `p-${++seq}`, no: String(p.no), name: p.name, winner: p.winner ?? '', saved: s };
};
const rawInput = (d: DraftPrize): PrizeInput => ({ no: Number(d.no), name: d.name.trim(), winner: d.winner.trim() || null });
/** 下載用：工號沒改過才帶出已儲存的姓名、部門 */
const sheetRow = (d: DraftPrize) => {
  const s = d.saved && (d.saved.winner ?? '') === d.winner.trim() ? d.saved : null;
  return { ...rawInput(d), winnerName: s?.winnerName ?? null, winnerDept: s?.winnerDept ?? null };
};

export default function PrizesTab({ event }: EventTabProps) {
  const notify = useNotify();
  const stations = event.stations.filter(s => s.kind === 'gift' && isPrizeMode(s.giftMode));
  const [stationId, setStationId] = useState(stations[0]?.id ?? '');
  const [saved, setSaved] = useState<PrizeRow[] | null>(null);
  const [draft, setDraft] = useState<DraftPrize[]>([]);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<SaveResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [winnerMenu, setWinnerMenu] = useState<HTMLElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const narrow = useMediaQuery('(max-width:700px)', { noSsr: true });
  const prizesUrl = (sid: string) => `/events/${encodeURIComponent(event.id)}/stations/${encodeURIComponent(sid)}/prizes`;
  const base = prizesUrl(stationId);

  const load = useCallback(() => {
    setSaved(null);
    setConflict(null);
    api.get<PrizeRow[]>(base)
      .then(rows => { setSaved(rows); setDraft(rows.map(toDraft)); setError(''); })
      .catch(e => setError(e instanceof ApiError ? e.message : '無法載入獎項，請稍後再試'));
  }, [base]);

  useEffect(() => { if (stationId) load(); }, [stationId, load]);

  if (!stations.length) {
    return <Alert severity="info">這場活動沒有獎項關卡。請到「活動設定」新增領取關卡，並把禮品類型設成「獎項」。</Alert>;
  }
  if (!saved) return error ? <Alert severity="error">{error}</Alert> : <Loading />;

  // 現場抽的關卡沒有事先指定的得獎人，畫面上的得獎人是領取紀錄上的人，不會送出
  const draw = stations.find(s => s.id === stationId)?.giftMode === 'draw';
  const toInput = (d: DraftPrize): PrizeInput => (draw ? { ...rawInput(d), winner: null } : rawInput(d));
  const toDrafts = (prizes: PrizeInput[], rows: PrizeRow[]) =>
    prizes.map(p => fromInput(draw ? { ...p, winner: rows.find(x => x.no === p.no)?.winner ?? null } : p, rows));

  const set = (key: string, patch: Partial<DraftPrize>) => setDraft(d => d.map(x => (x.key === key ? { ...x, ...patch } : x)));
  const nextNo = () => draft.reduce((m, x) => Math.max(m, Number(x.no) || 0), 0) + 1;
  const counts = (pick: (d: DraftPrize) => string) => draft.reduce((m, d) => m.set(pick(d), (m.get(pick(d)) ?? 0) + 1), new Map<string, number>());
  const noCount = counts(d => d.no.trim());
  const winnerCount = counts(d => d.winner.trim());
  const badNo = (d: DraftPrize) => !/^\d+$/.test(d.no.trim()) || Number(d.no) < 1 || Number(d.no) > PRIZE_NO_MAX || noCount.get(d.no.trim())! > 1;
  const badWinner = (d: DraftPrize) => !!d.winner.trim() && winnerCount.get(d.winner.trim())! > 1;
  const dup = draft.find(badWinner)?.winner.trim();
  const tooMany = draft.length > MAX_PRIZES;
  const valid = !tooMany && draft.every(d => !badNo(d) && d.name.trim() && !badWinner(d));
  const dirty = JSON.stringify(draft.map(toInput)) !== JSON.stringify(toInputs(saved, draw));
  const claimed = saved.filter(p => p.claimedAt !== null).length;
  const assigned = saved.filter(p => p.winner).length;

  const save = async () => {
    setBusy(true);
    setError('');
    setConflict(null);
    try {
      const r = await savePrizes(
        { get: () => api.get(base), put: body => api.put(base, body) }, saved, draft.map(toInput), draw,
        (latest, prizes) => { setSaved(latest); setDraft(toDrafts(prizes, latest)); },
      );
      if (r.conflicts.length) {
        setConflict(r);
        return;
      }
      notify(r.merged ? '已儲存獎項清單，別人剛存的內容也保留了' : '已儲存獎項清單', 'success');
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '儲存失敗，請稍後再試');
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file: File) => {
    const r = await parsePrizeFile(file).catch(() => ({ ok: false as const, error: '無法讀取這個檔案，請確認是 Excel 檔' }));
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError('');
    setDraft(toDrafts(r.prizes, saved));
    notify(`已讀入 ${r.prizes.length} 項，確認無誤後請按「儲存」`, 'info');
  };

  /** 得獎名單包含這場活動所有獎項關卡，以已儲存的資料為準 */
  const exportWinners = async (unclaimedOnly: boolean) => {
    setWinnerMenu(null);
    setError('');
    try {
      const all = await Promise.all(stations.map(async s => ({ station: s.name, prizes: await api.get<PrizeRow[]>(prizesUrl(s.id)) })));
      const rows = winnerRows(all, unclaimedOnly);
      if (rows.length) downloadWinners(event.name, rows, unclaimedOnly);
      else notify(unclaimedOnly ? '沒有還沒領獎的得獎人' : '還沒有得獎人', 'info');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '無法下載得獎名單，請稍後再試');
    }
  };

  /** 一項獎項的各個欄位，桌機放進表格、手機放進卡片 */
  const cells = (d: DraftPrize) => {
    const s = d.saved;
    const locked = s?.claimedAt != null;
    const sameWinner = s && (s.winner ?? '') === d.winner.trim();
    return {
      no: (
        <TextField size="small" fullWidth value={d.no} disabled={locked || busy} error={badNo(d)} onChange={e => set(d.key, { no: e.target.value })}
          slotProps={{ htmlInput: { inputMode: 'numeric', 'aria-label': '編號' } }} />
      ),
      name: (
        <TextField size="small" fullWidth value={d.name} disabled={busy} error={!d.name.trim() || d.name.trim().length > PRIZE_NAME_MAX} onChange={e => set(d.key, { name: e.target.value })}
          placeholder="獎項名稱" slotProps={{ htmlInput: { maxLength: PRIZE_NAME_MAX, 'aria-label': '獎項名稱' } }} />
      ),
      winner: draw
        ? <Typography variant="body2" color={d.winner ? 'text.primary' : 'text.secondary'}>{d.winner || '尚未領取'}</Typography>
        : <TextField size="small" fullWidth value={d.winner} disabled={locked || busy} error={badWinner(d)} placeholder="尚未抽出"
            onChange={e => set(d.key, { winner: e.target.value })} slotProps={{ htmlInput: { 'aria-label': '得獎工號' } }} />,
      who: badWinner(d)
        ? <Typography variant="body2" color="error">工號重複</Typography>
        : sameWinner && s?.winnerName ? `${s.winnerName}｜${s.winnerDept}` : d.winner.trim() ? <Typography variant="body2" color="text.secondary">儲存後顯示</Typography> : null,
      status: locked ? <Chip size="small" color="success" label={`已領 ${fmtDT(s!.claimedAt!)}`} /> : d.winner.trim() ? <Chip size="small" variant="outlined" label="未領" /> : null,
      remove: (
        <Tooltip title={locked ? '已領取，不能刪除' : '刪除'}>
          <Box component="span">
            <IconButton aria-label={`刪除第 ${d.no} 項`} disabled={locked || busy} onClick={() => setDraft(x => x.filter(y => y.key !== d.key))}>
              <DeleteIcon />
            </IconButton>
          </Box>
        </Tooltip>
      ),
    };
  };

  return (
    <Stack spacing={2}>
      <Paper variant="outlined" sx={{ p: 3 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' }, mb: 1 }}>
          {stations.length > 1 && (
            <TextField select size="small" label="關卡" value={stationId} onChange={e => setStationId(e.target.value)} sx={{ minWidth: 200 }}
              disabled={dirty} helperText={dirty ? '有未儲存的變更，請先儲存或復原再切換關卡' : undefined}>
              {stations.map(s => <MenuItem key={s.id} value={s.id}>{s.name}</MenuItem>)}
            </TextField>
          )}
          <Typography sx={{ fontWeight: 700 }}>
            {draw ? `共 ${saved.length} 項，已領 ${claimed} 項` : `共 ${saved.length} 項，已填得獎人 ${assigned} 項，已領 ${claimed} 項`}
          </Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary">
          {draw
            ? '這是現場抽（扭蛋）的關卡：報到人員刷識別證後輸入扭蛋上的編號，系統記錄這個人領了第幾項。'
              + '同一項只能發一次，一人最多得一項。已領取的獎項不能刪除，輸錯編號請在掃描畫面或「名單與報表」撤銷後重刷。'
              + '可以從 Excel 匯入，欄位是「編號、獎項」。'
            : '報到人員在這個關卡刷得獎人的識別證時，系統會自動找出他得到第幾項並記錄領取；不在得獎名單的人會顯示「不在得獎名單」。'
              + '按「儲存」後，得獎看板會馬上顯示得獎人並標示「待領獎」，還沒公布的得獎人請先不要存。'
              + '一人最多得一項。已領取的獎項不能刪除或更換得獎人，要更換請先到「名單與報表」撤銷領獎紀錄。'
              + '可以從 Excel 匯入，欄位是「編號、獎項、工號」，工號可以先空白，抽出後再填。'}
        </Typography>
      </Paper>

      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        {!draw && (
          <Tooltip title={dirty ? '有未儲存的變更，請先儲存或復原' : ''}>
            <Box component="span">
              <Button variant="contained" startIcon={<HowToRegIcon />} disabled={dirty || !saved.length} component={Link}
                to={`/admin/events/${encodeURIComponent(event.id)}/winners?station=${encodeURIComponent(stationId)}`}>
                登記得獎人
              </Button>
            </Box>
          </Tooltip>
        )}
        <Button startIcon={<AddIcon />} disabled={busy || draft.length >= MAX_PRIZES}
          onClick={() => setDraft(d => [...d, newDraft(nextNo())])}>
          新增一項
        </Button>
        <Button startIcon={<UploadFileIcon />} disabled={busy} onClick={() => fileRef.current?.click()}>匯入 Excel</Button>
        <Button startIcon={<DownloadIcon />} onClick={() => downloadWorkbook(`${event.name}_獎項.xlsx`, prizeTemplate(draft.map(sheetRow), draw))}>
          下載 Excel
        </Button>
        <Button startIcon={<GroupsIcon />} onClick={e => setWinnerMenu(e.currentTarget)}>下載得獎名單</Button>
        <Menu anchorEl={winnerMenu} open={!!winnerMenu} onClose={() => setWinnerMenu(null)}>
          <MenuItem onClick={() => void exportWinners(false)}>全部得獎人</MenuItem>
          <MenuItem onClick={() => void exportWinners(true)}>只有還沒領獎的人</MenuItem>
        </Menu>
        <BoardLinkButton eventId={event.id} eventName={event.name} />
        <input ref={fileRef} hidden type="file" accept=".xlsx,.xls,.csv"
          onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importFile(f); }} />
      </Stack>

      {!draw && <QuotaTable key={stationId} slots={draft} busy={busy} blank={newDraft} onChange={setDraft} />}

      {narrow ? (
        // 手機：一項一張卡片，獎項名稱佔整行
        <Stack spacing={1}>
          {draft.map(d => {
            const c = cells(d);
            return (
              <Paper key={d.key} variant="outlined" sx={{ p: 1.5 }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Box sx={{ width: 72, flexShrink: 0 }}>{c.no}</Box>
                  <Box sx={{ flex: 1, minWidth: 0 }}>{c.name}</Box>
                  {c.remove}
                </Stack>
                <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 1 }}>
                  <Typography variant="body2" color="text.secondary">{draw ? '領獎工號' : '得獎工號'}</Typography>
                  <Box sx={{ minWidth: 0, flex: draw ? undefined : 1 }}>{c.winner}</Box>
                  {c.who && <Typography variant="body2">{c.who}</Typography>}
                  {c.status}
                </Stack>
              </Paper>
            );
          })}
          {draft.length === 0 && <Typography variant="body2" color="text.secondary">{EMPTY}</Typography>}
        </Stack>
      ) : (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 90 }}>編號</TableCell>
                <TableCell>獎項名稱</TableCell>
                <TableCell sx={{ width: 150 }}>{draw ? '領獎工號' : '得獎工號'}</TableCell>
                <TableCell>得獎人</TableCell>
                <TableCell>領取</TableCell>
                <TableCell align="right" />
              </TableRow>
            </TableHead>
            <TableBody>
              {draft.map(d => {
                const c = cells(d);
                return (
                  <TableRow key={d.key}>
                    <TableCell>{c.no}</TableCell>
                    <TableCell>{c.name}</TableCell>
                    <TableCell>{c.winner}</TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{c.who}</TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{c.status}</TableCell>
                    <TableCell align="right">{c.remove}</TableCell>
                  </TableRow>
                );
              })}
              {draft.length === 0 && (
                <TableRow><TableCell colSpan={6}><Typography variant="body2" color="text.secondary">{EMPTY}</Typography></TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {tooMany && <Alert severity="error">獎項最多 {MAX_PRIZES} 項，目前有 {draft.length} 項</Alert>}
      {draft.some(d => /^\d+$/.test(d.no.trim()) && Number(d.no) > PRIZE_NO_MAX) && <Alert severity="error">獎項編號最大是 {PRIZE_NO_MAX}</Alert>}
      {error && <Alert ref={reveal} severity="error">{error}</Alert>}
      <PrizeSaveBar conflict={conflict} valid={valid} dirty={dirty} busy={busy}
        dup={dup ? `工號 ${dup} 同時填在第 ${draft.filter(d => d.winner.trim() === dup).map(d => d.no).join('、')} 項` : ''}
        onSave={() => void save()} onRevert={() => { setDraft(saved.map(toDraft)); setConflict(null); }} />
    </Stack>
  );
}
