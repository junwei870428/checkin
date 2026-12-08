import { Box, Button, Divider, Paper, Stack, Typography } from '@mui/material';
import { useState } from 'react';
import type { CheckinStation } from '../../../shared/checkin';
import { fmtDT } from '../../format';
import { ConfirmDialog } from '../ConfirmDialog';
import type { FailedItem } from './offlineQueue';

const who = (f: FailedItem) => f.name ?? f.code;

export function FailedList({ items, stations, onResolve }: {
  items: FailedItem[];
  stations: CheckinStation[];
  onResolve: (clientId: string) => void;
}) {
  const [pending, setPending] = useState<FailedItem | null>(null);
  const stationName = (f: FailedItem) => stations.find(s => s.id === f.stationId)?.name ?? '已不存在的關卡';
  if (!items.length) return null;

  return (
    <>
      <Typography color="error" sx={{ fontWeight: 700, mt: 3 }}>上傳失敗的紀錄</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        這些紀錄伺服器沒有收下，還留在這台裝置。請照原因處理，例如重新刷一次或請活動承辦人補登，處理好再按「已處理」。
      </Typography>
      <Paper variant="outlined" sx={{ borderColor: 'error.main' }}>
        {items.map((f, i) => (
          <Box key={f.clientId}>
            {i > 0 && <Divider />}
            <Stack direction="row" spacing={1.5} sx={{ px: 2, py: 1.25, alignItems: 'center' }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography noWrap>{f.name ? `${f.name}（${f.code}）` : f.code}</Typography>
                <Typography variant="body2" color="text.secondary">{stationName(f)}｜{fmtDT(f.scannedAt)}</Typography>
                <Typography variant="body2" color="error">{f.message}</Typography>
              </Box>
              <Button size="small" color="inherit" sx={{ flexShrink: 0 }} onClick={() => setPending(f)}>已處理</Button>
            </Stack>
          </Box>
        ))}
      </Paper>
      <ConfirmDialog
        open={!!pending}
        title="這筆已經處理好了？"
        confirmText="已處理"
        body={pending ? `${who(pending)} 的${stationName(pending)}紀錄會從這台裝置移除，無法復原。請確認已經重新刷過，或已經交給活動承辦人補登。` : ''}
        onClose={() => setPending(null)}
        onConfirm={() => { if (pending) onResolve(pending.clientId); }}
      />
    </>
  );
}
