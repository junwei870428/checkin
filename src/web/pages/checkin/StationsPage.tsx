import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import HowToRegIcon from '@mui/icons-material/HowToReg';
import LogoutIcon from '@mui/icons-material/Logout';
import RedeemIcon from '@mui/icons-material/Redeem';
import { Alert, Box, Button, CardActionArea, Container, Paper, Stack, Typography } from '@mui/material';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth';
import { loadCheckinContext, useEventPoll, useLoad } from '../../components/checkin/data';
import { primeAudio } from '../../components/checkin/feedback';
import { pendingCount } from '../../components/checkin/offlineStorage';
import { PhaseAlert } from '../../components/checkin/PhaseAlert';
import { useCheckinSession } from '../../components/checkin/session';
import { Loading } from '../../components/Loading';

export default function StationsPage() {
  const session = useCheckinSession();
  const { logout } = useAuth();
  const navigate = useNavigate();
  const { state, retry } = useLoad(() => loadCheckinContext(session));
  const live = useEventPoll(session);
  const pending = pendingCount(session.cacheKey);

  const pick = (stationId: string) => {
    primeAudio();
    navigate(`${session.scanPath}?station=${encodeURIComponent(stationId)}`);
  };

  return (
    <Container maxWidth="sm" sx={{ py: 4 }}>
      <Typography variant="body2" color="text.secondary">{state.status === 'ready' && `${state.data.event.name}｜`}{session.label}</Typography>
      <Typography variant="h5" sx={{ fontWeight: 700, mt: 0.5, mb: 3 }}>選擇你負責的關卡</Typography>
      {state.status === 'loading' && <Loading />}
      {state.status === 'error' && (
        <Alert severity="error" action={<Button color="inherit" size="small" onClick={retry}>重試</Button>}>
          {state.message}
        </Alert>
      )}
      {state.status === 'ready' && (
        <>
          <PhaseAlert
            phase={(live ?? state.data).phase}
            event={(live ?? state.data).event}
            now={() => Date.now() + (live?.clockOffset ?? 0)}
            backend={!!session.backTo}
          />
          {pending > 0 && (
            <Alert severity="warning" sx={{ mb: 2 }}>這台裝置還有 {pending} 筆離線紀錄沒有上傳，請選一個關卡進入掃描畫面，才會開始上傳</Alert>
          )}
          <Stack spacing={1.5}>
            {state.data.stations.map(s => (
              <Paper key={s.id} variant="outlined" sx={{ overflow: 'hidden' }}>
                <CardActionArea onClick={() => pick(s.id)} sx={{ p: 2.5 }}>
                  <Stack direction="row" spacing={2} sx={{ alignItems: 'center' }}>
                    {s.kind === 'checkin'
                      ? <HowToRegIcon color="primary" sx={{ fontSize: 36 }} />
                      : <RedeemIcon color="primary" sx={{ fontSize: 36 }} />}
                    <Box>
                      <Typography variant="h6">{s.name}</Typography>
                      {s.kind === 'gift' && s.requireCheckin && (
                        <Typography variant="body2" color="text.secondary">需先完成入場報到才能通過</Typography>
                      )}
                    </Box>
                  </Stack>
                </CardActionArea>
              </Paper>
            ))}
          </Stack>
        </>
      )}
      {session.backTo
        ? <Button sx={{ mt: 3 }} color="inherit" startIcon={<ArrowBackIcon />} component={Link} to={session.backTo}>回後台</Button>
        : <Button sx={{ mt: 3 }} color="inherit" startIcon={<LogoutIcon />} onClick={() => logout()}>登出</Button>}
    </Container>
  );
}
