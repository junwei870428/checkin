import FingerprintIcon from '@mui/icons-material/Fingerprint';
import KeyIcon from '@mui/icons-material/Key';
import LogoutIcon from '@mui/icons-material/Logout';
import PasswordIcon from '@mui/icons-material/Password';
import QrCodeScannerIcon from '@mui/icons-material/QrCodeScanner';
import { AppBar, Box, Chip, Container, IconButton, ListItemIcon, Menu, MenuItem, Tab, Tabs, Toolbar, Tooltip, Typography } from '@mui/material';
import { Suspense, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../auth';
import { Loading } from '../../components/Loading';
import { DESKTOP } from '../../desktop';
import { ChangePasswordDialog } from './ChangePasswordDialog';
import { PasskeysDialog } from './PasskeysDialog';

const TABS = [
  { to: '/admin/events', label: '活動' },
  { to: '/admin/employees', label: '員工資料' },
  { to: '/admin/accounts', label: '系統帳號' },
  { to: '/admin/audit', label: '操作紀錄' },
].filter(t => !DESKTOP || t.to !== '/admin/accounts');

export default function AdminLayout() {
  const { me, logout } = useAuth();
  const { pathname } = useLocation();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<'password' | 'passkeys' | null>(null);
  if (me?.type !== 'user') return null;
  const isAdmin = me.role === 'admin';
  const tab = TABS.find(t => pathname.startsWith(t.to))?.to ?? false;
  return (
    <Box>
      <AppBar position="sticky" sx={{ top: 'env(safe-area-inset-top, 0px)' }}>
        <Toolbar sx={{ gap: 1.5 }}>
          <QrCodeScannerIcon />
          <Typography variant="h6" noWrap sx={{ flex: 1, fontWeight: 700 }}>活動報到系統</Typography>
          {!DESKTOP && <Typography variant="body2" sx={{ display: { xs: 'none', sm: 'block' } }}>{me.name}</Typography>}
          <Chip size="small" label={DESKTOP ? '單機版' : isAdmin ? '系統管理員' : '活動承辦人'} sx={{ bgcolor: 'rgba(255,255,255,.18)', color: 'inherit' }} />
          {!DESKTOP && (
            <>
              <Tooltip title="密碼與通行金鑰">
                <IconButton color="inherit" onClick={e => setMenu(e.currentTarget)}><KeyIcon /></IconButton>
              </Tooltip>
              <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
                <MenuItem onClick={() => { setMenu(null); setDialog('password'); }}>
                  <ListItemIcon><PasswordIcon fontSize="small" /></ListItemIcon>修改密碼
                </MenuItem>
                <MenuItem onClick={() => { setMenu(null); setDialog('passkeys'); }}>
                  <ListItemIcon><FingerprintIcon fontSize="small" /></ListItemIcon>通行金鑰
                </MenuItem>
              </Menu>
              <Tooltip title="登出">
                <IconButton color="inherit" onClick={() => logout()}><LogoutIcon /></IconButton>
              </Tooltip>
            </>
          )}
        </Toolbar>
        {isAdmin && (
          <Tabs
            value={tab}
            textColor="inherit"
            variant="scrollable"
            sx={{ px: 1 }}
            slotProps={{ indicator: { sx: { bgcolor: 'currentColor', height: 3 } } }}
          >
            {TABS.map(t => <Tab key={t.to} value={t.to} label={t.label} component={Link} to={t.to} />)}
          </Tabs>
        )}
      </AppBar>
      <Container maxWidth="lg" sx={{ py: 3 }}>
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </Container>
      <ChangePasswordDialog open={dialog === 'password'} onClose={() => setDialog(null)} />
      <PasskeysDialog open={dialog === 'passkeys'} onClose={() => setDialog(null)} />
    </Box>
  );
}
