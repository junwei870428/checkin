import AddIcon from '@mui/icons-material/Add';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import CloseIcon from '@mui/icons-material/Close';
import DeleteIcon from '@mui/icons-material/Delete';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { Box, Button, IconButton, Menu, MenuItem, Paper, Stack, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';
import { useRef, useState } from 'react';
import type { BoardTheme } from '../../../../shared/board';
import {
  BOARD_IMAGE_MAX_BYTES, BOARD_IMAGES_MAX, BOARD_LAYOUTS, NOTICE_TEXT_MAX, NOTICE_TITLE_MAX, QR_URL_MAX, SHORT_TEXT_MAX, WIDGET_LABELS, ZONE_AREAS, ZONE_WIDGETS_MAX,
  changeLayout, newWidget, type BoardLayoutId, type BoardWidget, type BoardWidgetType, type BoardZone,
} from '../../../../shared/board-layout';
import { api, ApiError } from '../../../api';

const HINTS: Partial<Record<BoardWidgetType, string>> = {
  hero: '顯示最新一位得獎者，有人領獎時自動換人',
  list: '所有獎項與得獎人，太長時自動捲動',
  stats: '每個抽獎關卡已抽出幾項、還剩幾項',
  clock: '目前日期與時間',
};

/** 版型的小示意圖 */
function LayoutIcon({ id }: { id: BoardLayoutId }) {
  const l = BOARD_LAYOUTS[id];
  return (
    <Box sx={{ width: 64, height: 36, display: 'grid', gap: '3px', gridTemplateColumns: l.cols, gridTemplateRows: l.rows, gridTemplateAreas: l.areas }}>
      {l.zones.map((_, i) => <Box key={i} sx={{ gridArea: ZONE_AREAS[i], bgcolor: 'primary.main', opacity: 0.25 + i * 0.25, borderRadius: '3px' }} />)}
    </Box>
  );
}

/** datetime-local 欄位用的本地時間字串 */
const toLocal = (ms: number) => {
  if (!ms) return '';
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

/** 「版面與元件」分頁：選版型、每個區塊放哪些元件 */
export function BoardZonesEditor({ t, setT, eventId, images, setImages, setError }: {
  t: BoardTheme;
  setT: (f: (t: BoardTheme) => BoardTheme) => void;
  eventId: string;
  images: string[];
  setImages: (f: (ids: string[]) => string[]) => void;
  setError: (m: string) => void;
}) {
  const names = BOARD_LAYOUTS[t.layout].zones;
  const setZone = (i: number, f: (z: BoardZone) => BoardZone) => setT(x => ({ ...x, zones: x.zones.map((z, k) => (k === i ? f(z) : z)) }));
  const setWidget = (i: number, j: number, w: BoardWidget) => setZone(i, z => ({ ...z, widgets: z.widgets.map((v, k) => (k === j ? w : v)) }));
  const move = (i: number, j: number, by: number) => setZone(i, z => {
    const ws = [...z.widgets];
    const [w] = ws.splice(j, 1);
    ws.splice(j + by, 0, w!);
    return { ...z, widgets: ws };
  });

  return (
    <Stack spacing={2}>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>版型</Typography>
      <ToggleButtonGroup exclusive size="small" value={t.layout} sx={{ flexWrap: 'wrap' }}
        onChange={(_, v: BoardLayoutId | null) => v && setT(x => ({ ...x, layout: v, zones: changeLayout(x.zones, v) }))}>
        {(Object.keys(BOARD_LAYOUTS) as BoardLayoutId[]).map(id => (
          <ToggleButton key={id} value={id} sx={{ flexDirection: 'column', gap: 0.5, px: 1, py: 1, width: 104 }}>
            <LayoutIcon id={id} />
            <Typography variant="caption" sx={{ lineHeight: 1.2 }}>{BOARD_LAYOUTS[id].label}</Typography>
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Typography variant="caption" color="text.secondary">每個區塊可以放好幾個元件，會輪流顯示。換版型時原本各區的元件會保留。</Typography>

      {t.zones.map((z, i) => (
        <Paper key={`${t.layout}-${i}`} variant="outlined" sx={{ p: 1.5 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
            <Typography sx={{ fontWeight: 700, flex: 1 }}>「{names[i]}」區</Typography>
            {z.widgets.length > 1 && (
              <TextField size="small" type="number" label="每個停幾秒" value={z.seconds} sx={{ width: 110 }}
                onChange={e => setZone(i, x => ({ ...x, seconds: Number(e.target.value) || 0 }))} slotProps={{ htmlInput: { min: 5, max: 300 } }} />
            )}
          </Stack>
          <Stack spacing={1}>
            {z.widgets.map((w, j) => (
              <Paper key={j} variant="outlined" sx={{ p: 1, bgcolor: 'action.hover' }}>
                <Stack direction="row" sx={{ alignItems: 'center' }}>
                  <Typography variant="body2" sx={{ fontWeight: 700, flex: 1 }}>{j + 1}. {WIDGET_LABELS[w.type]}</Typography>
                  <IconButton size="small" aria-label="往上移" disabled={j === 0} onClick={() => move(i, j, -1)}><ArrowUpwardIcon fontSize="small" /></IconButton>
                  <IconButton size="small" aria-label="往下移" disabled={j === z.widgets.length - 1} onClick={() => move(i, j, 1)}><ArrowDownwardIcon fontSize="small" /></IconButton>
                  <IconButton size="small" aria-label="移除元件" disabled={z.widgets.length === 1} onClick={() => setZone(i, x => ({ ...x, widgets: x.widgets.filter((_, k) => k !== j) }))}>
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </Stack>
                <WidgetFields w={w} onChange={v => setWidget(i, j, v)} eventId={eventId} images={images} setImages={setImages} setT={setT} setError={setError} />
              </Paper>
            ))}
            <AddWidget disabled={z.widgets.length >= ZONE_WIDGETS_MAX} onAdd={type => setZone(i, x => ({ ...x, widgets: [...x.widgets, newWidget(type)] }))} />
          </Stack>
        </Paper>
      ))}
    </Stack>
  );
}

function AddWidget({ disabled, onAdd }: { disabled: boolean; onAdd: (t: BoardWidgetType) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button size="small" startIcon={<AddIcon />} disabled={disabled} onClick={e => setAnchor(e.currentTarget)} sx={{ alignSelf: 'flex-start' }}>
        {disabled ? `最多 ${ZONE_WIDGETS_MAX} 個元件` : '加入元件'}
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        {(Object.keys(WIDGET_LABELS) as BoardWidgetType[]).map(type => (
          <MenuItem key={type} onClick={() => { setAnchor(null); onAdd(type); }}>{WIDGET_LABELS[type]}</MenuItem>
        ))}
      </Menu>
    </>
  );
}

function WidgetFields({ w, onChange, eventId, images, setImages, setT, setError }: {
  w: BoardWidget; onChange: (w: BoardWidget) => void; eventId: string; images: string[];
  setImages: (f: (ids: string[]) => string[]) => void; setT: (f: (t: BoardTheme) => BoardTheme) => void; setError: (m: string) => void;
}) {
  const hint = HINTS[w.type];
  if (hint) return <Typography variant="caption" color="text.secondary">{hint}</Typography>;
  switch (w.type) {
    case 'notice':
      return (
        <Stack spacing={1} sx={{ mt: 1 }}>
          <TextField size="small" label="標題" value={w.title} onChange={e => onChange({ ...w, title: e.target.value })} placeholder="例如：頭獎 20:30 開抽"
            slotProps={{ htmlInput: { maxLength: NOTICE_TITLE_MAX } }} />
          <TextField size="small" label="內容" multiline minRows={2} value={w.text} onChange={e => onChange({ ...w, text: e.target.value })}
            slotProps={{ htmlInput: { maxLength: NOTICE_TEXT_MAX } }} />
        </Stack>
      );
    case 'countdown':
      return (
        <Stack spacing={1} sx={{ mt: 1 }}>
          <TextField size="small" label="說明" value={w.label} onChange={e => onChange({ ...w, label: e.target.value })} placeholder="例如：距離頭獎開抽"
            slotProps={{ htmlInput: { maxLength: SHORT_TEXT_MAX } }} />
          <TextField size="small" label="目標時間" type="datetime-local" value={toLocal(w.at)}
            onChange={e => onChange({ ...w, at: e.target.value ? new Date(e.target.value).getTime() : 0 })} slotProps={{ inputLabel: { shrink: true } }} />
          <TextField size="small" label="時間到時顯示" value={w.done} onChange={e => onChange({ ...w, done: e.target.value })}
            slotProps={{ htmlInput: { maxLength: SHORT_TEXT_MAX } }} />
        </Stack>
      );
    case 'qr':
      return (
        <Stack spacing={1} sx={{ mt: 1 }}>
          <TextField size="small" label="網址" value={w.url} onChange={e => onChange({ ...w, url: e.target.value })} placeholder="https://"
            slotProps={{ htmlInput: { maxLength: QR_URL_MAX } }} />
          <TextField size="small" label="說明" value={w.caption} onChange={e => onChange({ ...w, caption: e.target.value })} placeholder="例如：掃描看活動相簿"
            slotProps={{ htmlInput: { maxLength: SHORT_TEXT_MAX } }} />
        </Stack>
      );
    case 'images':
      return <ImagesFields w={w} onChange={onChange} eventId={eventId} images={images} setImages={setImages} setT={setT} setError={setError} />;
    default:
      return null;
  }
}

function ImagesFields({ w, onChange, eventId, images, setImages, setT, setError }: {
  w: Extract<BoardWidget, { type: 'images' }>; onChange: (w: BoardWidget) => void; eventId: string; images: string[];
  setImages: (f: (ids: string[]) => string[]) => void; setT: (f: (t: BoardTheme) => BoardTheme) => void; setError: (m: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const base = `/events/${encodeURIComponent(eventId)}/board/images`;
  const src = (id: string) => `/api${base}/${id}`;
  const thumb = { width: 88, height: 56, objectFit: 'contain', bgcolor: '#fff', border: 1, borderColor: 'divider', borderRadius: 1, display: 'block' } as const;
  const unused = images.filter(id => !w.ids.includes(id));

  const upload = (file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return setError('圖片只能是 PNG、JPG 或 WebP');
    if (file.size > BOARD_IMAGE_MAX_BYTES) return setError('圖片檔案太大，請小於 200KB');
    const r = new FileReader();
    r.onload = () => {
      setBusy(true);
      api.post<{ id: string }>(base, { data: r.result })
        .then(({ id }) => { setImages(x => [...x, id]); onChange({ ...w, ids: [...w.ids, id] }); setError(''); })
        .catch(e => setError(e instanceof ApiError ? e.message : '無法上傳圖片'))
        .finally(() => setBusy(false));
    };
    r.readAsDataURL(file);
  };
  // 從圖庫刪除：所有圖片輪播都拿掉這張，開著的看板也會立即拿掉
  const remove = (id: string) => {
    api.del(`${base}/${id}`)
      .then(() => {
        setImages(x => x.filter(v => v !== id));
        setT(x => ({ ...x, zones: x.zones.map(z => ({ ...z, widgets: z.widgets.map(v => (v.type === 'images' ? { ...v, ids: v.ids.filter(k => k !== id) } : v)) })) }));
      })
      .catch(e => setError(e instanceof ApiError ? e.message : '無法刪除圖片'));
  };

  return (
    <Stack spacing={1} sx={{ mt: 1 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        {w.ids.map(id => (
          <Box key={id} sx={{ position: 'relative' }}>
            <Box component="img" src={src(id)} alt="" sx={thumb} />
            <IconButton size="small" aria-label="不放這張" onClick={() => onChange({ ...w, ids: w.ids.filter(v => v !== id) })}
              sx={{ position: 'absolute', top: -10, right: -10, bgcolor: 'background.paper', boxShadow: 1, '&:hover': { bgcolor: 'background.paper' } }}>
              <CloseIcon sx={{ fontSize: 14 }} />
            </IconButton>
          </Box>
        ))}
        {w.ids.length === 0 && <Typography variant="body2" color="text.secondary">還沒有選圖片，看板上會跳過這個元件</Typography>}
      </Stack>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Button size="small" startIcon={<UploadFileIcon />} disabled={busy || images.length >= BOARD_IMAGES_MAX} onClick={() => fileRef.current?.click()}>
          {images.length >= BOARD_IMAGES_MAX ? `圖庫已滿 ${BOARD_IMAGES_MAX} 張` : busy ? '上傳中…' : '上傳圖片'}
        </Button>
        <TextField size="small" type="number" label="每張停幾秒" value={w.seconds} sx={{ width: 110 }}
          onChange={e => onChange({ ...w, seconds: Number(e.target.value) || 0 })} slotProps={{ htmlInput: { min: 3, max: 60 } }} />
        <input ref={fileRef} hidden type="file" accept="image/png,image/jpeg,image/webp"
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file); }} />
      </Stack>
      <Typography variant="caption" color="text.secondary">PNG、JPG 或 WebP，每張 200KB 內，每場活動最多 {BOARD_IMAGES_MAX} 張；建議橫式 16:9。</Typography>
      {unused.length > 0 && (
        <>
          <Typography variant="caption" sx={{ fontWeight: 700 }}>圖庫裡的其他圖片（點一下加入）</Typography>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            {unused.map(id => (
              <Box key={id} sx={{ position: 'relative' }}>
                <Box component="button" type="button" onClick={() => onChange({ ...w, ids: [...w.ids, id] })} aria-label="加入這張圖片"
                  sx={{ p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}>
                  <Box component="img" src={src(id)} alt="" sx={{ ...thumb, opacity: 0.7 }} />
                </Box>
                <Tooltip title="從圖庫刪除">
                  <IconButton size="small" aria-label="從圖庫刪除" onClick={() => remove(id)}
                    sx={{ position: 'absolute', top: -10, right: -10, bgcolor: 'background.paper', boxShadow: 1, '&:hover': { bgcolor: 'background.paper' } }}>
                    <DeleteIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </Tooltip>
              </Box>
            ))}
          </Stack>
        </>
      )}
    </Stack>
  );
}
