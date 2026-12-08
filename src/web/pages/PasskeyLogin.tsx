import FingerprintIcon from '@mui/icons-material/Fingerprint';
import { Alert, Button, Divider, Stack } from '@mui/material';
import { useState } from 'react';
import { ApiError } from '../api';
import { useAuth } from '../auth';
import { loginWithPasskey, passkeySupported } from '../passkey';

export function PasskeyLogin() {
  const { refresh } = useAuth();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!passkeySupported) return null;

  const login = async () => {
    setErr('');
    setBusy(true);
    try {
      await loginWithPasskey();
      await refresh();
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : '登入失敗，請稍後再試');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack spacing={2}>
      <Divider>或</Divider>
      <Button variant="outlined" size="large" startIcon={<FingerprintIcon />} disabled={busy} onClick={login}>
        用通行金鑰登入（Face ID／指紋）
      </Button>
      {err && <Alert severity="error">{err}</Alert>}
    </Stack>
  );
}
