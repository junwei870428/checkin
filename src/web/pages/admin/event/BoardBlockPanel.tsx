import AddIcon from '@mui/icons-material/Add';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import CloseIcon from '@mui/icons-material/Close';
import CompressIcon from '@mui/icons-material/Compress';
import DeleteIcon from '@mui/icons-material/Delete';
import ExpandIcon from '@mui/icons-material/Expand';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import { Box, Button, IconButton, Menu, MenuItem, Paper, Stack, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';
import { useRef, useState, type ReactNode } from 'react';
import { BOARD_LOGO_MAX_BYTES, BOARD_SUBTITLE_MAX, BOARD_TITLE_MAX, type BoardTheme } from '../../../../shared/board';
import {
  BLOCK_WIDGETS_MAX, BOARD_IMAGE_MAX_BYTES, BOARD_IMAGES_MAX, BOARD_TEMPLATES, GRID_COLS, GRID_ROWS, NOTICE_TEXT_MAX, NOTICE_TITLE_MAX, QR_URL_MAX, SHORT_TEXT_MAX, TICKER_MAX, WIDGET_LABELS,
  moveBlock, newWidget, resizeBlock, type BoardBlock, type BoardWidget, type BoardWidgetType,
} from '../../../../shared/board-layout';
import { api, ApiError } from '../../../api';
import { blockLabel, type BoardDrag } from './BoardCanvas';

const HINTS: Record<BoardWidgetType, string> = {
  title: '看板名稱、副標題與 Logo',
  count: '例如「已抽出 3 / 20 項」',
  bunting: '一整排三角彩旗',
  ticker: '一行字從右往左跑',
  hero: '最新一位得獎者，有人得獎時自動換人',
  list: '所有獎項與得獎人，太長時自動捲動',
  images: '一張或多張圖片輪流播放',
  notice: '標題加幾行字',
  countdown: '倒數到指定時間',
  clock: '目前日期與時間',
  qr: '讓大家掃描開啟網址',
  stats: '每個抽獎關卡抽出幾項、還剩幾項',
};
const TYPES = Object.keys(WIDGET_LABELS) as BoardWidgetType[];

/** 元件庫：拖到右邊畫面上，或點一下自動找空位 */
export function WidgetLibrary({ drag, onAdd }: { drag: BoardDrag; onAdd: (type: BoardWidgetType) => void }) {
  return (
    <Box>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>元件</Typography>
      <Typography variant="caption" color="text.secondary">拖到畫面上想放的位置，或點一下自動放到空位。</Typography>
      <Box sx={{ mt: 1, display: 'grid', gap: 1, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        {TYPES.map(type => (
          <Paper key={type} variant="outlined" component="button" type="button" aria-label={`加入${WIDGET_LABELS[type]}`}
            onPointerDown={e => drag.begin(e, { kind: 'new', type })} {...drag.handlers} onClick={() => { if (!drag.wasDrag()) onAdd(type); }}
            sx={{ p: 1, textAlign: 'left', font: 'inherit', cursor: 'grab', touchAction: 'none', '&:hover, &:focus-visible': { borderColor: 'primary.main', bgcolor: 'action.hover' } }}>
            <Typography variant="body2" sx={{ fontWeight: 700 }}>{WIDGET_LABELS[type]}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', lineHeight: 1.35 }}>{HINTS[type]}</Typography>
          </Paper>
        ))}
      </Box>
    </Box>
  );
}

/** 範本：一次把整個版面排好 */
export function TemplatePicker({ onPick }: { onPick: (id: string) => void }) {
  return (
    <Box>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>套用範本</Typography>
      <Typography variant="caption" color="text.secondary">畫面上的元件會照順序搬進新的位置，之後還是可以拖動。</Typography>
      <Box sx={{ mt: 1, display: 'grid', gap: 1, gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        {Object.entries(BOARD_TEMPLATES).map(([id, { label, cut }]) => (
          <Paper key={id} variant="outlined" component="button" type="button" onClick={() => onPick(id)}
            sx={{ p: 0.75, font: 'inherit', cursor: 'pointer', '&:hover, &:focus-visible': { borderColor: 'primary.main', bgcolor: 'action.hover' } }}>
            <Box aria-hidden sx={{ position: 'relative', aspectRatio: '16 / 9', mb: 0.5 }}>
              {cut(GRID_ROWS).map(([x, y, w, h], i) => (
                <Box key={i} sx={{
                  position: 'absolute', left: `${(x / GRID_COLS) * 100}%`, top: `${(y / GRID_ROWS) * 100}%`, width: `${(w / GRID_COLS) * 100}%`, height: `${(h / GRID_ROWS) * 100}%`,
                  bgcolor: 'primary.main', opacity: 0.3 + i * 0.2, border: '1px solid #fff', borderRadius: '3px',
                }} />
              ))}
            </Box>
            <Typography variant="caption" sx={{ lineHeight: 1.2, display: 'block' }}>{label}</Typography>
          </Paper>
        ))}
      </Box>
    </Box>
  );
}

interface EditProps {
  t: BoardTheme;
  /** tag 相同的連續修改（例如打字）復原時算一次 */
  setT: (f: (t: BoardTheme) => BoardTheme, tag?: string) => void;
  eventId: string;
  images: string[];
  setImages: (f: (ids: string[]) => string[]) => void;
  /** 圖片從圖庫刪掉了，整份設定（含復原紀錄）都要拿掉它 */
  onImageGone: (id: string) => void;
  setError: (m: string) => void;
}

/** 選取一塊時的設定：位置大小、裡面放哪些元件 */
export function BlockPanel({ i, onBack, onRemove, ...p }: EditProps & { i: number; onBack: () => void; onRemove: () => void }) {
  const { t, setT } = p;
  const b = t.blocks[i]!;
  const setBlocks = (blocks: BoardBlock[], tag: string) => setT(x => ({ ...x, blocks }), tag);
  const setBlock = (f: (b: BoardBlock) => BoardBlock, tag?: string) => setT(x => ({ ...x, blocks: x.blocks.map((v, k) => (k === i ? f(v) : v)) }), tag);
  const swap = (j: number, by: number) => setBlock(x => {
    const ws = [...x.widgets];
    const [w] = ws.splice(j, 1);
    ws.splice(j + by, 0, w!);
    return { ...x, widgets: ws };
  });
  const nudge = (dx: number, dy: number) => moveBlock(t.blocks, i, b.x + dx, b.y + dy).blocks;
  const grow = (dw: number, dh: number) => {
    // 右邊、下面沒空間時往左、往上長
    for (const side of [1, -1]) {
      const next = resizeBlock(t.blocks, i, dw ? (side > 0 ? 'e' : 'w') : (side > 0 ? 's' : 'n'), dw * side, dh * side);
      if (next[i]!.w !== b.w || next[i]!.h !== b.h) return next;
    }
    return null;
  };
  const step = (label: string, icon: ReactNode, next: BoardBlock[] | null) => {
    const same = !next || ['x', 'y', 'w', 'h'].every(k => next[i]![k as 'x'] === b[k as 'x']);
    return <IconButton size="small" aria-label={label} title={label} disabled={same} onClick={() => setBlocks(next!, `step${i}`)}>{icon}</IconButton>;
  };

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" sx={{ alignItems: 'center' }}>
        <Button size="small" startIcon={<ArrowBackIcon />} onClick={onBack}>元件庫</Button>
        <Button size="small" color="error" startIcon={<DeleteIcon />} onClick={onRemove} sx={{ ml: 'auto' }}>刪除這一塊</Button>
      </Stack>
      <Typography sx={{ fontWeight: 700 }}>{blockLabel(b)}</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'auto repeat(4, 32px)', alignItems: 'center', justifyContent: 'start', columnGap: 0.5 }}>
        <Typography variant="body2" color="text.secondary" sx={{ mr: 1 }}>移動</Typography>
        {step('往左一格', <ArrowBackIcon fontSize="small" />, nudge(-1, 0))}
        {step('往右一格', <ArrowForwardIcon fontSize="small" />, nudge(1, 0))}
        {step('往上一格', <ArrowUpwardIcon fontSize="small" />, nudge(0, -1))}
        {step('往下一格', <ArrowDownwardIcon fontSize="small" />, nudge(0, 1))}
        <Typography variant="body2" color="text.secondary" sx={{ mr: 1 }}>寬 {b.w}・高 {b.h}</Typography>
        {step('變窄一格', <CompressIcon fontSize="small" sx={{ transform: 'rotate(90deg)' }} />, grow(-1, 0))}
        {step('加寬一格', <ExpandIcon fontSize="small" sx={{ transform: 'rotate(90deg)' }} />, grow(1, 0))}
        {step('變矮一格', <CompressIcon fontSize="small" />, grow(0, -1))}
        {step('加高一格', <ExpandIcon fontSize="small" />, grow(0, 1))}
      </Box>

      {b.widgets.map((w, j) => (
        <Paper key={j} variant="outlined" sx={{ p: 1.5 }}>
          {b.widgets.length > 1 && (
            <Stack direction="row" sx={{ alignItems: 'center' }}>
              <Typography variant="body2" sx={{ fontWeight: 700, flex: 1 }}>{j + 1}. {WIDGET_LABELS[w.type]}</Typography>
              <IconButton size="small" aria-label="往上移" disabled={j === 0} onClick={() => swap(j, -1)}><ArrowUpwardIcon fontSize="small" /></IconButton>
              <IconButton size="small" aria-label="往下移" disabled={j === b.widgets.length - 1} onClick={() => swap(j, 1)}><ArrowDownwardIcon fontSize="small" /></IconButton>
              <IconButton size="small" aria-label="移除元件" onClick={() => setBlock(x => ({ ...x, widgets: x.widgets.filter((_, k) => k !== j) }))}><CloseIcon fontSize="small" /></IconButton>
            </Stack>
          )}
          <WidgetFields {...p} w={w} onChange={v => setBlock(x => ({ ...x, widgets: x.widgets.map((o, k) => (k === j ? v : o)) }), `w${i}-${j}`)} />
        </Paper>
      ))}
      {b.widgets.length > 1 && (
        <TextField size="small" type="number" label="每個元件停幾秒" value={b.seconds} sx={{ width: 160 }}
          onChange={e => setBlock(x => ({ ...x, seconds: Number(e.target.value) || 0 }), `sec${i}`)} slotProps={{ htmlInput: { min: 5, max: 300 } }} />
      )}
      <AddWidget disabled={b.widgets.length >= BLOCK_WIDGETS_MAX} onAdd={type => setBlock(x => ({ ...x, widgets: [...x.widgets, newWidget(type)] }))} />
    </Stack>
  );
}

/** datetime-local 欄位用的本地時間字串 */
const toLocal = (ms: number) => {
  if (!ms) return '';
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

function AddWidget({ disabled, onAdd }: { disabled: boolean; onAdd: (t: BoardWidgetType) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button size="small" startIcon={<AddIcon />} disabled={disabled} onClick={e => setAnchor(e.currentTarget)} sx={{ alignSelf: 'flex-start' }}>
        {disabled ? `一塊最多 ${BLOCK_WIDGETS_MAX} 個元件` : '在這一塊輪流顯示另一個元件'}
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        {TYPES.map(type => (
          <MenuItem key={type} onClick={() => { setAnchor(null); onAdd(type); }}>{WIDGET_LABELS[type]}</MenuItem>
        ))}
      </Menu>
    </>
  );
}

function WidgetFields({ w, onChange, ...p }: EditProps & { w: BoardWidget; onChange: (w: BoardWidget) => void }) {
  switch (w.type) {
    case 'title':
      return (
        <>
          <TitleFields {...p} />
          <ToggleButtonGroup exclusive size="small" fullWidth value={w.align} aria-label="標題對齊" onChange={(_, align: 'left' | 'center' | null) => align && onChange({ ...w, align })} sx={{ mt: 1.5 }}>
            <ToggleButton value="left">靠左</ToggleButton>
            <ToggleButton value="center">置中</ToggleButton>
          </ToggleButtonGroup>
        </>
      );
    case 'ticker':
      return (
        <TextField size="small" fullWidth label="跑馬燈文字" value={w.text} onChange={e => onChange({ ...w, text: e.target.value })} placeholder="例如：感謝贊助廠商"
          multiline minRows={2} sx={{ mt: 1 }} slotProps={{ htmlInput: { maxLength: TICKER_MAX } }} />
      );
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
      return <ImagesFields {...p} w={w} onChange={onChange} />;
    default:
      return <Typography variant="caption" color="text.secondary">{HINTS[w.type]}</Typography>;
  }
}

/** 標題、副標題與 Logo 是整個看板共用的，放幾塊標題都顯示一樣的內容 */
function TitleFields({ t, setT, setError }: EditProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const loadLogo = (file: File) => {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) return setError('Logo 只能是 PNG、JPG、WebP 或 SVG 圖片');
    if (file.size > BOARD_LOGO_MAX_BYTES) return setError('Logo 檔案太大，請小於 200KB');
    const r = new FileReader();
    r.onload = () => { setT(x => ({ ...x, logo: r.result as string })); setError(''); };
    r.readAsDataURL(file);
  };
  return (
    <Stack spacing={1.5} sx={{ mt: 1 }}>
      <TextField size="small" label="看板標題" value={t.title} onChange={e => setT(x => ({ ...x, title: e.target.value }), 'title')}
        helperText="空白時用活動名稱" slotProps={{ htmlInput: { maxLength: BOARD_TITLE_MAX } }} />
      <TextField size="small" label="副標題" value={t.subtitle} onChange={e => setT(x => ({ ...x, subtitle: e.target.value }), 'subtitle')}
        placeholder="例如：感謝大家一年的辛勞" slotProps={{ htmlInput: { maxLength: BOARD_SUBTITLE_MAX } }} />
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        {t.logo
          ? <Box component="img" src={t.logo} alt="Logo" sx={{ height: 40, maxWidth: 120, objectFit: 'contain', border: 1, borderColor: 'divider', borderRadius: 1, p: 0.5 }} />
          : <Typography variant="body2" color="text.secondary">沒有 Logo</Typography>}
        <Button size="small" onClick={() => fileRef.current?.click()}>{t.logo ? '更換 Logo' : '上傳 Logo'}</Button>
        {t.logo && <Button size="small" color="error" onClick={() => setT(x => ({ ...x, logo: null }))}>移除</Button>}
        <input ref={fileRef} hidden type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) loadLogo(file); }} />
      </Stack>
    </Stack>
  );
}

function ImagesFields({ w, onChange, eventId, images, setImages, onImageGone, setError }: EditProps & {
  w: Extract<BoardWidget, { type: 'images' }>; onChange: (w: BoardWidget) => void;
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
      .then(() => onImageGone(id))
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
