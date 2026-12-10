import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Stack, Switch, TextField, ToggleButton, ToggleButtonGroup, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BOARD_LOGO_MAX_BYTES, BOARD_PRESETS, BOARD_SUBTITLE_MAX, BOARD_TITLE_MAX, presetTheme,
  type BoardData, type BoardLayout, type BoardPreset, type BoardScale, type BoardTheme,
} from '../../../../shared/board';
import { api, ApiError } from '../../../api';
import { useNotify } from '../../../components/notify';
import { BoardView } from '../../board/BoardPage';

const W = 1920;
const H = 1080;

/** 預覽用的假資料：8 項獎品，抽出 3 項 */
function sample(eventName: string, theme: BoardTheme): BoardData {
  const won = [['王小明', '資訊室'], ['李小華', '業務部'], ['陳美玲', '財務部']] as const;
  const names = ['頭獎 iPad', '二獎 氣炸鍋', '三獎 吸塵器', '四獎 電影票', '五獎 咖啡機', '六獎 藍牙耳機', '七獎 保溫瓶', '八獎 禮券'];
  return {
    event: { name: eventName },
    rehearsal: false,
    theme,
    stations: [{
      id: 'preview', name: '抽獎',
      prizes: names.map((name, i) => {
        const w = won[i];
        return { no: i + 1, name, winnerName: w?.[0] ?? null, winnerDept: w?.[1] ?? null, at: w ? i + 1 : null };
      }),
    }],
  };
}

/** 看板外觀設定：左邊調整，右邊即時預覽電視畫面（1920×1080 縮小顯示） */
export function BoardThemeDialog({ open, eventId, eventName, theme, onClose, onSaved }: {
  open: boolean; eventId: string; eventName: string; theme: BoardTheme; onClose: () => void; onSaved: (t: BoardTheme) => void;
}) {
  const notify = useNotify();
  const narrow = useMediaQuery(useTheme().breakpoints.down('md'));
  const [t, setT] = useState(theme);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [k, setK] = useState(0.4);

  useEffect(() => { if (open) { setT(theme); setError(''); } }, [open, theme]);
  // 對話框有開場動畫，預覽框掛上去的時間不固定，用 callback ref 在掛上時開始量寬度
  const roRef = useRef<ResizeObserver | null>(null);
  const boxRef = useCallback((el: HTMLDivElement | null) => {
    roRef.current?.disconnect();
    roRef.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => setK(el.clientWidth / W));
    ro.observe(el);
    roRef.current = ro;
  }, []);

  const set = <K extends keyof BoardTheme>(key: K, v: BoardTheme[K]) => setT(x => ({ ...x, [key]: v }));
  // 換主題時顏色與彩旗換成該主題的預設，文字、Logo、版面保留
  const pick = (preset: BoardPreset) => setT(x => {
    const p = presetTheme(preset);
    return { ...x, preset, bg: p.bg, primary: p.primary, accent: p.accent, bunting: p.bunting };
  });

  const loadLogo = (file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) {
      setError('Logo 只能是 PNG、JPG、WebP 或 SVG 圖片');
      return;
    }
    if (file.size > BOARD_LOGO_MAX_BYTES) {
      setError('Logo 檔案太大，請小於 200KB');
      return;
    }
    const r = new FileReader();
    r.onload = () => { set('logo', r.result as string); setError(''); };
    r.readAsDataURL(file);
  };

  const save = () => {
    setSaving(true);
    setError('');
    api.put<BoardTheme>(`/events/${encodeURIComponent(eventId)}/board/theme`, t)
      .then(saved => { onSaved(saved); notify('已儲存看板外觀，開著的看板幾秒內會自動更新', 'success'); onClose(); })
      .catch(e => setError(e instanceof ApiError ? e.message : '無法儲存看板外觀'))
      .finally(() => setSaving(false));
  };

  const color = (key: 'bg' | 'primary' | 'accent', label: string) => (
    <TextField type="color" size="small" label={label} value={t[key]} onChange={e => set(key, e.target.value.toUpperCase())}
      sx={{ flex: 1, minWidth: 96 }} slotProps={{ htmlInput: { 'aria-label': label } }} />
  );

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xl" fullScreen={narrow}>
      <DialogTitle>看板外觀</DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'grid', gap: 3, gridTemplateColumns: { xs: '1fr', md: '340px minmax(0, 1fr)' }, alignItems: 'start' }}>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <TextField select size="small" label="主題" value={t.preset} onChange={e => pick(e.target.value as BoardPreset)}>
              {(Object.keys(BOARD_PRESETS) as BoardPreset[]).map(p => <MenuItem key={p} value={p}>{BOARD_PRESETS[p].label}</MenuItem>)}
            </TextField>
            <TextField size="small" label="看板標題" placeholder={eventName} value={t.title} onChange={e => set('title', e.target.value)}
              helperText="空白時用活動名稱" slotProps={{ htmlInput: { maxLength: BOARD_TITLE_MAX } }} />
            <TextField size="small" label="副標題" value={t.subtitle} onChange={e => set('subtitle', e.target.value)}
              placeholder="例如：感謝大家一年的辛勞" slotProps={{ htmlInput: { maxLength: BOARD_SUBTITLE_MAX } }} />
            <Stack direction="row" spacing={1}>
              {color('bg', '背景')}
              {color('primary', '大字報')}
              {color('accent', '清單')}
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ mt: '4px !important' }}>
              文字顏色會依底色自動調整，不會出現看不清楚的字。
            </Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              {t.logo
                ? <Box component="img" src={t.logo} alt="Logo" sx={{ height: 40, maxWidth: 120, objectFit: 'contain', border: 1, borderColor: 'divider', borderRadius: 1, p: 0.5 }} />
                : <Typography variant="body2" color="text.secondary">沒有 Logo</Typography>}
              <Button size="small" onClick={() => fileRef.current?.click()}>{t.logo ? '更換 Logo' : '上傳 Logo'}</Button>
              {t.logo && <Button size="small" color="error" onClick={() => set('logo', null)}>移除</Button>}
              <input ref={fileRef} hidden type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"
                onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) loadLogo(file); }} />
            </Stack>
            <Typography variant="body2" sx={{ fontWeight: 700 }}>版面</Typography>
            <ToggleButtonGroup exclusive size="small" fullWidth value={t.layout} onChange={(_, v: BoardLayout | null) => v && set('layout', v)}>
              <ToggleButton value="both">大字報＋清單</ToggleButton>
              <ToggleButton value="list">只有清單</ToggleButton>
              <ToggleButton value="hero">只有大字報</ToggleButton>
            </ToggleButtonGroup>
            <Typography variant="body2" sx={{ fontWeight: 700 }}>字體大小</Typography>
            <ToggleButtonGroup exclusive size="small" fullWidth value={t.scale} onChange={(_, v: BoardScale | null) => v && set('scale', v)}>
              <ToggleButton value="normal">一般</ToggleButton>
              <ToggleButton value="large">加大（遠距離觀看）</ToggleButton>
            </ToggleButtonGroup>
            <Stack>
              <FormControlLabel control={<Switch checked={t.bunting} onChange={e => set('bunting', e.target.checked)} />} label="顯示頂端彩旗" />
              <FormControlLabel control={<Switch checked={t.showDept} onChange={e => set('showDept', e.target.checked)} />} label="顯示得獎人部門" />
            </Stack>
          </Stack>

          <Box>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>預覽（電視 1920×1080，獎項與得獎人是範例）</Typography>
            <Box ref={boxRef} sx={{ width: '100%', height: H * k, overflow: 'hidden', border: 1, borderColor: 'divider', borderRadius: 1 }}>
              <Box sx={{ width: W, height: H, transform: `scale(${k})`, transformOrigin: 'top left', position: 'relative' }}>
                <BoardView data={sample(eventName, t)} preview />
              </Box>
            </Box>
          </Box>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={() => setT(x => ({ ...presetTheme(x.preset), title: x.title, subtitle: x.subtitle, logo: x.logo }))} sx={{ mr: 'auto' }}>
          恢復預設顏色與版面
        </Button>
        <Button onClick={onClose}>取消</Button>
        <Button variant="contained" onClick={save} disabled={saving}>儲存</Button>
      </DialogActions>
    </Dialog>
  );
}
