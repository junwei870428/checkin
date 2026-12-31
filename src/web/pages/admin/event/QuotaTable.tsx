import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import {
  Box, Button, IconButton, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip, Typography,
} from '@mui/material';
import { useRef, useState } from 'react';
import { PRIZE_NAME_MAX } from '../../../../shared/events-admin';
import { prizeGroups, setQuota, type PrizeGroup, type PrizeSlot } from '../../../prizeGroups';

interface Props<T extends PrizeSlot> {
  slots: T[];
  busy: boolean;
  blank: (no: number, name: string) => T;
  onChange: (slots: T[]) => void;
}

/** 獎項總表：設定每個獎項有幾個名額。改的是下方清單的列數，跟清單一起儲存 */
export function QuotaTable<T extends PrizeSlot>({ slots, busy, blank, onChange }: Props<T>) {
  const [name, setName] = useState('');
  const [quota, setQuotaText] = useState('1');
  const [error, setError] = useState('');
  const groups = prizeGroups(slots);

  const add = () => {
    const n = name.trim();
    if (groups.some(g => g.name === n)) {
      setError(`已經有「${n}」，請直接修改它的名額`);
      return;
    }
    const r = setQuota(slots, n, Number(quota), no => blank(no, n));
    if (typeof r === 'string') {
      setError(r);
      return;
    }
    onChange(r);
    setName('');
    setQuotaText('1');
    setError('');
  };

  return (
    <Paper variant="outlined">
      <Box sx={{ p: 2, pb: 1 }}>
        <Typography sx={{ fontWeight: 700 }}>獎項與名額</Typography>
        <Typography variant="body2" color="text.secondary">名額是這個獎項最多有幾位得獎人，額滿就不能再登記。修改後要按最下面的「儲存」。</Typography>
      </Box>
      {groups.length > 0 && (
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>獎項</TableCell>
                <TableCell sx={{ width: 120 }}>名額</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>已登記</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>已領</TableCell>
                <TableCell sx={{ width: 56 }} />
              </TableRow>
            </TableHead>
            <TableBody>
              {groups.map(g => (
                <TableRow key={g.name}>
                  <TableCell sx={{ overflowWrap: 'anywhere' }}>{g.name}</TableCell>
                  <TableCell><QuotaField group={g} slots={slots} busy={busy} blank={blank} onChange={onChange} /></TableCell>
                  <TableCell align="right">{g.assigned}</TableCell>
                  <TableCell align="right">{g.claimed}</TableCell>
                  <TableCell>
                    <Tooltip title={g.assigned ? '已經有得獎人，不能刪除' : '刪除這個獎項'}>
                      <Box component="span">
                        <IconButton size="small" aria-label={`刪除獎項 ${g.name}`} disabled={busy || g.assigned > 0}
                          onClick={() => onChange(slots.filter(s => s.name.trim() !== g.name))}>
                          <DeleteIcon />
                        </IconButton>
                      </Box>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Stack component="form" direction="row" spacing={1} useFlexGap sx={{ p: 2, flexWrap: 'wrap', alignItems: 'flex-start' }}
        onSubmit={e => { e.preventDefault(); add(); }}>
        <TextField size="small" label="新獎項名稱" value={name} disabled={busy} error={!!error} helperText={error} sx={{ flex: '1 1 200px' }}
          onChange={e => { setName(e.target.value); setError(''); }} slotProps={{ htmlInput: { maxLength: PRIZE_NAME_MAX } }} />
        <TextField size="small" label="名額" value={quota} disabled={busy} sx={{ width: 90 }}
          onChange={e => { setQuotaText(e.target.value); setError(''); }} slotProps={{ htmlInput: { inputMode: 'numeric' } }} />
        <Button type="submit" startIcon={<AddIcon />} disabled={busy || !name.trim()} sx={{ minHeight: 40 }}>新增獎項</Button>
      </Stack>
    </Paper>
  );
}

function QuotaField<T extends PrizeSlot>({ group, slots, busy, blank, onChange }: Props<T> & { group: PrizeGroup }) {
  /** 游標在欄位裡時才有值。每次都從進入欄位時的清單算起，打「10」途中的「1」才不會先刪掉名額 */
  const [typing, setTyping] = useState<{ text: string; error: string } | null>(null);
  const start = useRef(slots);
  const type = (text: string) => {
    const r = setQuota(start.current, group.name, Number(text), no => blank(no, group.name));
    setTyping({ text, error: typeof r === 'string' ? r : '' });
    onChange(typeof r === 'string' ? start.current : r);
  };
  return (
    <TextField size="small" value={typing?.text ?? group.quota} disabled={busy} error={!!typing?.error} helperText={typing?.error}
      onFocus={() => { start.current = slots; }} onChange={e => type(e.target.value)} onBlur={() => { if (!typing?.error) setTyping(null); }}
      slotProps={{ htmlInput: { inputMode: 'numeric', 'aria-label': `${group.name} 的名額` } }} />
  );
}
