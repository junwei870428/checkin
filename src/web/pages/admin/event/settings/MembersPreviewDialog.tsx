import { Alert, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import type { MemberIssues, MembersPreview } from '../../../../../shared/events-admin';

const MAX_SHOWN = 50;

const listEmpNos = (empNos: string[]) =>
  empNos.slice(0, MAX_SHOWN).join('、') + (empNos.length > MAX_SHOWN ? `……只列出前 ${MAX_SHOWN} 個，共 ${empNos.length} 個` : '');

export function MemberIssueAlerts({ unknown, inactive, numericEmpNo }: MemberIssues & { numericEmpNo: number }) {
  return (
    <>
      {numericEmpNo > 0 && (
        <Alert severity="warning">工號欄有 {numericEmpNo} 格是數字格式，前導零可能已遺失，請確認 Excel 工號欄設為文字格式。</Alert>
      )}
      {unknown.length > 0 && (
        <Alert severity="warning">有 {unknown.length} 個工號不在員工資料裡，目前不能報到：{listEmpNos(unknown)}</Alert>
      )}
      {inactive.length > 0 && (
        <Alert severity="warning">有 {inactive.length} 個工號已停用，目前不能報到：{listEmpNos(inactive)}</Alert>
      )}
    </>
  );
}

export interface MembersPreviewDialogProps {
  fileName: string;
  preview: MembersPreview;
  numericEmpNo: number;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function MembersPreviewDialog({ fileName, preview, numericEmpNo, busy, onClose, onConfirm }: MembersPreviewDialogProps) {
  const { total, added, removed, same, unknown, inactive } = preview;
  const current = same + removed;
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>確認匯入：{fileName}</DialogTitle>
      <DialogContent dividers>
        <Typography sx={{ mb: 1.5 }}>
          檔案共 {total} 個工號。
          {current > 0 ? `確認後會取代目前 ${current} 人的名單，不在檔案裡的人會被移除。` : '目前還沒有名單，確認後會用這份檔案建立。'}
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ mb: 2, flexWrap: 'wrap' }}>
          <Chip color="success" label={`新增 ${added} 人`} />
          <Chip color="warning" label={`移除 ${removed} 人`} />
          <Chip label={`不變 ${same} 人`} />
        </Stack>
        <Stack spacing={1}>
          {total === 0 && <Alert severity="error">這份檔案裡沒有任何工號，確認後名單會變成 0 人。</Alert>}
          <MemberIssueAlerts unknown={unknown} inactive={inactive} numericEmpNo={numericEmpNo} />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>取消</Button>
        <Button variant="contained" disabled={busy} onClick={onConfirm}>確認取代</Button>
      </DialogActions>
    </Dialog>
  );
}
