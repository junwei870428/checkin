import DeleteIcon from '@mui/icons-material/Delete';
import FingerprintIcon from '@mui/icons-material/Fingerprint';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import type { PasskeyInfo } from '../../../shared/types';
import { api, ApiError } from '../../api';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useNotify } from '../../components/notify';
import { fmtDateTime } from '../../format';
import { addPasskey, passkeySupported } from '../../passkey';

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : '系統發生錯誤，請稍後再試');

export function PasskeysDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const notify = useNotify();
  const [items, setItems] = useState<PasskeyInfo[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<PasskeyInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    setItems(null);
    setError('');
    api.get<PasskeyInfo[]>('/passkeys').then(setItems, e => {
      setItems([]);
      setError(errMsg(e));
    });
  }, [open]);

  const add = async () => {
    setBusy(true);
    setError('');
    try {
      const pk = await addPasskey();
      setItems(v => [...(v ?? []), pk]);
      notify('已新增通行金鑰，下次可以在登入頁用通行金鑰登入', 'success');
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (pk: PasskeyInfo) => {
    setError('');
    try {
      await api.del(`/passkeys/${encodeURIComponent(pk.id)}`);
      setItems(v => v?.filter(x => x.id !== pk.id) ?? null);
      notify('已刪除通行金鑰', 'success');
    } catch (e) {
      setError(errMsg(e));
    }
  };

  return (
    <>
      <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
        <DialogTitle>通行金鑰</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            新增後，這台裝置可以用 Face ID、指紋或 Windows Hello 登入後台，不用輸入密碼。原本的密碼仍然可以使用。
          </Typography>
          {!passkeySupported && <Alert severity="info" sx={{ mb: 2 }}>這個瀏覽器不支援通行金鑰，請換用新版的 Safari、Chrome 或 Edge。</Alert>}
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          {items === null ? (
            <Box sx={{ display: 'grid', placeItems: 'center', py: 3 }}><CircularProgress size={28} /></Box>
          ) : items.length === 0 ? (
            <Typography color="text.secondary">還沒有新增通行金鑰</Typography>
          ) : (
            <List disablePadding>
              {items.map(pk => (
                <ListItem
                  key={pk.id}
                  divider
                  disableGutters
                  secondaryAction={
                    <IconButton edge="end" aria-label={`刪除 ${pk.name} 的通行金鑰`} onClick={() => setTarget(pk)}>
                      <DeleteIcon />
                    </IconButton>
                  }
                >
                  <ListItemText
                    primary={pk.name}
                    secondary={`新增於 ${fmtDateTime(pk.createdAt)}・${pk.lastUsedAt ? `上次使用 ${fmtDateTime(pk.lastUsedAt)}` : '還沒用來登入過'}`}
                  />
                </ListItem>
              ))}
            </List>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>關閉</Button>
          <Button variant="contained" startIcon={<FingerprintIcon />} disabled={!passkeySupported || busy} onClick={add}>
            新增通行金鑰
          </Button>
        </DialogActions>
      </Dialog>
      <ConfirmDialog
        open={!!target}
        title="刪除通行金鑰"
        body={`刪除後，「${target?.name ?? ''}」上的這把通行金鑰就不能再登入。裝置裡留下的通行金鑰可以到裝置的密碼設定移除。`}
        confirmText="刪除"
        danger
        onClose={() => setTarget(null)}
        onConfirm={() => target && void remove(target)}
      />
    </>
  );
}
