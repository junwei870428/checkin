import CloseIcon from '@mui/icons-material/Close';
import DeleteIcon from '@mui/icons-material/Delete';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { Box, Button, IconButton, Slider, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useRef, useState } from 'react';
import { BACKGROUND_DIM_MAX, type BoardBackground } from '../../../../shared/board';
import { BOARD_IMAGE_LIMITS } from '../../../../shared/board-layout';
import { api, ApiError } from '../../../api';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { IMAGE_ACCEPT, shrinkImage } from '../../../shrinkImage';

const LIMIT = BOARD_IMAGE_LIMITS.bg;

/** 背景圖：上傳、挑一張、鋪滿方式與淡化 */
export function BoardBackgroundFields({ value, onChange, eventId, backgrounds, setBackgrounds, onImageGone, setError, busy, setBusy }: {
  value: BoardBackground | null;
  onChange: (v: BoardBackground | null, tag?: string) => void;
  eventId: string;
  backgrounds: string[];
  setBackgrounds: (f: (ids: string[]) => string[]) => void;
  onImageGone: (id: string) => void;
  setError: (m: string) => void;
  busy: boolean;
  setBusy: (v: boolean) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const base = `/events/${encodeURIComponent(eventId)}/board/images`;
  const full = backgrounds.length >= LIMIT.count;
  const pick = (image: string) => onChange({ fit: 'cover', dim: 30, ...value, image });

  const upload = async (file: File) => {
    setBusy(true);
    setError('');
    try {
      const { id } = await api.post<{ id: string }>(base, { data: await shrinkImage(file, LIMIT.bytes), kind: 'bg' });
      setBackgrounds(x => [...x, id]);
      pick(id);
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : '無法上傳背景圖');
    } finally {
      setBusy(false);
    }
  };
  const remove = (id: string) => {
    api.del(`${base}/${id}`).then(() => onImageGone(id)).catch(e => setError(e instanceof ApiError ? e.message : '無法刪除背景圖'));
  };

  return (
    <Stack spacing={1}>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>背景圖</Typography>
      <Stack direction="row" useFlexGap spacing={1.5} sx={{ flexWrap: 'wrap' }}>
        {backgrounds.map((id, i) => (
          <Box key={id} sx={{ position: 'relative' }}>
            <Box component="button" type="button" aria-label={`使用第 ${i + 1} 張背景圖`} aria-pressed={value?.image === id} onClick={() => pick(id)}
              sx={{ p: 0, display: 'block', cursor: 'pointer', bgcolor: 'transparent', border: '3px solid', borderColor: value?.image === id ? 'primary.main' : 'divider', borderRadius: 1, overflow: 'hidden' }}>
              <Box component="img" src={`/api${base}/${id}`} alt="" sx={{ width: 96, height: 54, objectFit: 'cover', display: 'block' }} />
            </Box>
            <IconButton size="small" aria-label={`刪除第 ${i + 1} 張背景圖`} onClick={() => setAsking(id)}
              sx={{ position: 'absolute', top: -10, right: -10, bgcolor: 'background.paper', boxShadow: 1, '&:hover': { bgcolor: 'background.paper' } }}>
              <DeleteIcon sx={{ fontSize: 14 }} />
            </IconButton>
          </Box>
        ))}
      </Stack>
      <Stack direction="row" spacing={1}>
        <Button size="small" startIcon={<UploadFileIcon />} disabled={busy || full} onClick={() => fileRef.current?.click()}>
          {full ? `最多 ${LIMIT.count} 張` : busy ? '處理中…' : '上傳背景圖'}
        </Button>
        {value && <Button size="small" color="inherit" startIcon={<CloseIcon />} onClick={() => onChange(null)}>不用背景圖</Button>}
        <input ref={fileRef} hidden type="file" accept={IMAGE_ACCEPT} aria-label="背景圖檔案"
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file); }} />
      </Stack>
      <Typography variant="caption" color="text.secondary">
        建議橫式 1920×1080，重要圖案放中間。照片會自動縮小，不用自己壓。圖會從元件之間的空位露出來，可以先套用「左邊留白」範本。
      </Typography>
      {value && (
        <>
          <ToggleButtonGroup exclusive size="small" fullWidth value={value.fit} aria-label="背景圖顯示方式" onChange={(_, fit: 'cover' | 'contain' | null) => fit && onChange({ ...value, fit })}>
            <ToggleButton value="cover">鋪滿（裁掉多的邊）</ToggleButton>
            <ToggleButton value="contain">完整顯示</ToggleButton>
          </ToggleButtonGroup>
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', pr: 1 }}>
            <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>淡化 {value.dim}%</Typography>
            <Slider size="small" aria-label="背景圖淡化" value={value.dim} min={0} max={BACKGROUND_DIM_MAX} step={5} onChange={(_, dim) => onChange({ ...value, dim: dim as number }, 'dim')} />
          </Stack>
        </>
      )}
      <ConfirmDialog open={asking !== null} title="刪除這張背景圖" body="刪除後無法復原。電視上正在用這張的話，會馬上變回沒有背景圖。" confirmText="刪除" danger
        onClose={() => setAsking(null)} onConfirm={() => remove(asking!)} />
    </Stack>
  );
}
