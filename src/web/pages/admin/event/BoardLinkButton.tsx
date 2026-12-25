import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PaletteIcon from '@mui/icons-material/Palette';
import TvIcon from '@mui/icons-material/Tv';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import { type BoardLink, type BoardTheme } from '../../../../shared/board';
import { api, ApiError } from '../../../api';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useNotify } from '../../../components/notify';
import { BoardThemeDialog } from './BoardThemeDialog';

/** 獎項分頁上的「得獎看板」：產生電視用的唯讀連結、調整看板外觀 */
export function BoardLinkButton({ eventId, eventName }: { eventId: string; eventName: string }) {
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [ask, setAsk] = useState(false);
  const [theme, setTheme] = useState<BoardTheme | null>(null);
  const [styling, setStyling] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  const [backgrounds, setBackgrounds] = useState<string[]>([]);
  const base = `/events/${encodeURIComponent(eventId)}/board`;
  const url = token ? `${location.origin}/board/${token}` : '';

  const show = () => {
    setOpen(true);
    setError('');
    api.get<BoardLink>(base).then(r => { setToken(r.token); setTheme(r.theme); setImages(r.images); setBackgrounds(r.backgrounds); }).catch(e => setError(e instanceof ApiError ? e.message : '無法載入看板連結'));
  };
  const reset = () => {
    api.post<BoardLink>(base, {})
      .then(r => { setToken(r.token); notify(token ? '已重新產生看板連結，舊連結已失效' : '已建立看板連結', 'success'); })
      .catch(e => setError(e instanceof ApiError ? e.message : '無法產生看板連結'));
  };
  const copy = () => {
    navigator.clipboard.writeText(url).then(() => notify('已複製看板連結', 'success'), () => notify('無法複製，請手動選取連結', 'error'));
  };

  return (
    <>
      <Button startIcon={<TvIcon />} onClick={show}>得獎看板</Button>
      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>得獎看板</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {'用接電視的電腦開這個連結並按「全螢幕」，存好得獎人或現場抽登記後，看板會自動更新，顯示獎項與得獎人的姓名、部門（不顯示工號）。'
              + '連結不用登入，拿到的人都看得到得獎名單；外流時請按「重新產生」，舊連結會立即失效。'}
          </Typography>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          {token === undefined && !error && <Typography color="text.secondary">載入中…</Typography>}
          {token === null && <Typography>還沒有看板連結。</Typography>}
          {token && (
            <Stack spacing={1.5}>
              <TextField size="small" fullWidth value={url} slotProps={{ htmlInput: { readOnly: true, 'aria-label': '看板連結' } }} onFocus={e => e.target.select()} />
              <Stack direction="row" spacing={1}>
                <Button variant="contained" startIcon={<OpenInNewIcon />} href={url} target="_blank" rel="noopener">開啟看板</Button>
                <Button startIcon={<ContentCopyIcon />} onClick={copy}>複製連結</Button>
              </Stack>
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          {theme && <Button startIcon={<PaletteIcon />} onClick={() => setStyling(true)} sx={{ mr: 'auto' }}>外觀與版面</Button>}
          {token === null && <Button variant="contained" onClick={reset}>建立看板連結</Button>}
          {token && <Button color="error" onClick={() => setAsk(true)}>重新產生</Button>}
          <Button onClick={() => setOpen(false)}>關閉</Button>
        </DialogActions>
      </Dialog>
      {styling && theme && (
        <BoardThemeDialog eventId={eventId} eventName={eventName} theme={theme} images={images} setImages={setImages} backgrounds={backgrounds} setBackgrounds={setBackgrounds}
          onClose={() => setStyling(false)} onSaved={setTheme} />
      )}
      <ConfirmDialog
        open={ask}
        title="重新產生看板連結"
        body="舊的看板連結會立即失效，正在顯示的電視要改開新連結。"
        confirmText="重新產生"
        danger
        onClose={() => setAsk(false)}
        onConfirm={reset}
      />
    </>
  );
}
