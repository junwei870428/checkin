import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import type { UserAccount } from '../../../../shared/employees';
import { api, ApiError } from '../../../api';
import { useNotify } from '../../../components/notify';
import type { EventTabProps } from '../EventDetailPage';

export function ChangeOwnerButton({ event, reload }: EventTabProps) {
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<UserAccount[] | null>(null);
  const [ownerId, setOwnerId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const choices = users?.filter(u => !u.disabled && u.id !== event.ownerId);
  const ownerIsOrganizer = users?.find(u => u.id === event.ownerId)?.role === 'organizer';

  const show = () => {
    setOpen(true);
    setOwnerId('');
    setError('');
    api.get<UserAccount[]>('/users')
      .then(setUsers)
      .catch(e => setError(e instanceof ApiError ? e.message : '無法載入帳號，請稍後再試'));
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api.put(`/events/${encodeURIComponent(event.id)}/owner`, { ownerId });
      notify('已更換承辦人', 'success');
      setOpen(false);
      reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '更換失敗，請稍後再試');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="small" onClick={show}>更換承辦人</Button>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>更換承辦人</DialogTitle>
        <DialogContent>
          <Typography>目前的承辦人是 {event.ownerName}。更換後，只有新承辦人和系統管理員看得到這場活動。名單、報到人員帳號和紀錄都不會變。</Typography>
          <TextField select fullWidth label="新承辦人" value={ownerId} onChange={e => setOwnerId(e.target.value)} disabled={!choices?.length} sx={{ mt: 2 }}
            helperText={choices?.length === 0 ? '沒有其他可用的帳號，請先到「系統帳號」新增承辦人' : undefined}>
            {choices?.map(u => <MenuItem key={u.id} value={u.id}>{u.name}（{u.username}）</MenuItem>)}
          </TextField>
          {ownerIsOrganizer && (
            <Alert severity="warning" sx={{ mt: 2 }}>{event.ownerName}如果用後台帳號離線刷過卡，請他先上傳離線紀錄，更換後就不能上傳了。</Alert>
          )}
          {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>取消</Button>
          <Button variant="contained" disabled={!ownerId || busy} onClick={() => void save()}>更換承辦人</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
