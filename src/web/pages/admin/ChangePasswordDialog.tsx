import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from '@mui/material';
import { useState } from 'react';
import { PASSWORD_MAX, PASSWORD_MIN, type ChangePasswordBody } from '../../../shared/employees';
import { api, ApiError } from '../../api';
import { useNotify } from '../../components/notify';

const EMPTY = { current: '', next: '', confirm: '' };

export function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const notify = useNotify();
  const [f, setF] = useState(EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const tooShort = f.next !== '' && f.next.length < PASSWORD_MIN;
  const mismatch = f.confirm !== '' && f.confirm !== f.next;
  const ready = f.current !== '' && f.next.length >= PASSWORD_MIN && f.next.length <= PASSWORD_MAX && f.confirm === f.next;
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setF(v => ({ ...v, [k]: e.target.value }));
  const close = () => {
    setF(EMPTY);
    setError('');
    onClose();
  };
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const body: ChangePasswordBody = { current: f.current, next: f.next };
      await api.post('/auth/password', body);
      close();
      notify('密碼已更新，其他已登入的裝置需要用新密碼重新登入', 'success');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '系統發生錯誤，請稍後再試');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={close} maxWidth="xs" fullWidth>
      <DialogTitle>修改密碼</DialogTitle>
      <DialogContent>
        <Stack
          component="form"
          spacing={2}
          sx={{ mt: 1 }}
          onSubmit={e => {
            e.preventDefault();
            if (ready && !busy) void submit();
          }}
        >
          {error && <Alert severity="error">{error}</Alert>}
          <TextField label="目前的密碼" type="password" autoComplete="current-password" value={f.current} onChange={set('current')} autoFocus />
          <TextField
            label="新密碼"
            type="password"
            autoComplete="new-password"
            value={f.next}
            onChange={set('next')}
            error={tooShort}
            helperText={`至少 ${PASSWORD_MIN} 個字元`}
            slotProps={{ htmlInput: { maxLength: PASSWORD_MAX } }}
          />
          <TextField
            label="再輸入一次新密碼"
            type="password"
            autoComplete="new-password"
            value={f.confirm}
            onChange={set('confirm')}
            error={mismatch}
            helperText={mismatch ? '兩次輸入的新密碼不一樣' : ' '}
            slotProps={{ htmlInput: { maxLength: PASSWORD_MAX } }}
          />
          <button type="submit" hidden />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>取消</Button>
        <Button variant="contained" disabled={!ready || busy} onClick={submit}>更新密碼</Button>
      </DialogActions>
    </Dialog>
  );
}
