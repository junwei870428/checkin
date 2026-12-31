import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import HowToRegIcon from '@mui/icons-material/HowToReg';
import RedeemIcon from '@mui/icons-material/Redeem';
import { Box, Button, FormControlLabel, IconButton, MenuItem, Paper, Stack, Switch, TextField, Tooltip, Typography } from '@mui/material';
import type { GiftMode, StationDetail, StationKind } from '../../../../../shared/event';
import { GIFT_QUANTITY_MAX, MAX_STATIONS, STATION_NAME_MAX } from '../../../../../shared/events-admin';
import { DESKTOP } from '../../../../desktop';

export interface DraftStation {
  key: string;
  id?: string;
  name: string;
  kind: StationKind;
  requireCheckin: boolean;
  giftMode: GiftMode;
  /** 輸入框的原始字串，留空表示不限數量 */
  giftQuantity: string;
}

let seq = 0;

export const toDraftStation = (s: StationDetail): DraftStation => ({
  key: s.id, id: s.id, name: s.name, kind: s.kind, requireCheckin: s.requireCheckin,
  giftMode: s.giftMode, giftQuantity: s.giftQuantity === null ? '' : String(s.giftQuantity),
});

const newGiftStation = (requireCheckin: boolean): DraftStation =>
  ({ key: `new-${++seq}`, name: '領取紀念品', kind: 'gift', requireCheckin, giftMode: 'souvenir', giftQuantity: '' });

/** 數量欄位：留空為 null（不限），格式錯誤為 undefined */
export function parseQuantity(v: string): number | null | undefined {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return /^\d+$/.test(t) && n >= 1 && n <= GIFT_QUANTITY_MAX ? n : undefined;
}

export function StationsEditor({ stations, onChange }: { stations: DraftStation[]; onChange: (s: DraftStation[]) => void }) {
  const set = (key: string, patch: Partial<DraftStation>) => onChange(stations.map(s => (s.key === key ? { ...s, ...patch } : s)));
  const hasCheckin = stations.some(s => s.kind === 'checkin');
  return (
    <Paper variant="outlined" sx={{ p: 3 }}>
      <Typography sx={{ fontWeight: 700, mb: 0.5 }}>關卡</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {'每個關卡各自記錄，同一張識別證在同一個關卡只能通過一次。已有掃描紀錄（含已撤銷與演練紀錄）的關卡不能刪除，也不能變更禮品類型。'
          + (DESKTOP ? '' : '禮品關卡需要連線才能登記，不能離線刷卡。')}
      </Typography>
      <Stack spacing={1.5}>
        {stations.map(s => (
          <Stack key={s.key} direction={{ xs: 'column', sm: 'row' }} spacing={2} useFlexGap sx={{ alignItems: { sm: 'center' }, flexWrap: { sm: 'wrap' } }}>
            {s.kind === 'checkin' ? <HowToRegIcon color="primary" /> : <RedeemIcon color="primary" />}
            <TextField size="small" label="關卡名稱" value={s.name} onChange={e => set(s.key, { name: e.target.value })}
              error={!s.name.trim()} sx={{ minWidth: 200 }} slotProps={{ htmlInput: { maxLength: STATION_NAME_MAX } }} />
            {s.kind === 'gift' && (
              <TextField select size="small" label="禮品類型" value={s.giftMode} sx={{ minWidth: 130 }}
                onChange={e => set(s.key, { giftMode: e.target.value as GiftMode })}>
                <MenuItem value="souvenir">紀念品</MenuItem>
                <MenuItem value="prize">獎項（指定得獎人）</MenuItem>
                <MenuItem value="draw">獎項（現場抽）</MenuItem>
              </TextField>
            )}
            {s.kind === 'gift' && s.giftMode === 'souvenir' && (
              <TextField size="small" label="數量" placeholder="不限" value={s.giftQuantity} sx={{ width: 110 }}
                onChange={e => set(s.key, { giftQuantity: e.target.value })} error={parseQuantity(s.giftQuantity) === undefined}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }} />
            )}
            {s.kind === 'gift' && s.giftMode === 'prize' && (
              <Typography variant="body2" color="text.secondary">得獎名單在「獎項」分頁設定</Typography>
            )}
            {s.kind === 'gift' && s.giftMode === 'draw' && (
              <Typography variant="body2" color="text.secondary">獎項清單在「獎項」分頁設定，刷卡時輸入扭蛋編號</Typography>
            )}
            {s.kind === 'checkin' && <Typography variant="body2" color="text.secondary">入場報到關卡</Typography>}
            {s.kind === 'gift' && hasCheckin
              && <FormControlLabel control={<Switch checked={s.requireCheckin} onChange={e => set(s.key, { requireCheckin: e.target.checked })} />} label="需先完成入場報到" />}
            <Box sx={{ flex: 1 }} />
            {s.kind === 'gift' && (
              <Tooltip title="刪除關卡">
                <IconButton aria-label={`刪除${s.name}`} onClick={() => onChange(stations.filter(x => x.key !== s.key))}><DeleteIcon /></IconButton>
              </Tooltip>
            )}
          </Stack>
        ))}
        <Box>
          <Button startIcon={<AddIcon />} disabled={stations.length >= MAX_STATIONS} onClick={() => onChange([...stations, newGiftStation(hasCheckin)])}>
            新增領取關卡
          </Button>
        </Box>
      </Stack>
    </Paper>
  );
}
