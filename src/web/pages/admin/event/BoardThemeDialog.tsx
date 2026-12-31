import RedoIcon from '@mui/icons-material/Redo';
import UndoIcon from '@mui/icons-material/Undo';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, MenuItem, Stack, Switch, Tab, Tabs, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import {
  BOARD_PRESETS, parseBoardTheme, presetTheme, withImages, type BoardLink, type BoardPreset, type BoardScale, type BoardStation, type BoardTheme,
} from '../../../../shared/board';
import { BOARD_BLOCKS_MAX, REVEAL_LABELS, WIDGET_LABELS, applyTemplate, autoPlace, type BoardBlock, type BoardReveal, type BoardWidgetType } from '../../../../shared/board-layout';
import { api, ApiError } from '../../../api';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useNotify } from '../../../components/notify';
import { BoardView } from '../../board/BoardPage';
import { BoardBackgroundFields } from './BoardBackgroundFields';
import { BlockPanel, TemplatePicker, WidgetLibrary } from './BoardBlockPanel';
import { BoardCanvas, useBoardDrag } from './BoardCanvas';
import { useHistory } from './useHistory';

type Action = 'draft' | 'publish';

/** 主題帶出來的顏色 */
const colors = ({ bg, primary, accent }: BoardTheme) => ({ bg, primary, accent });

/** 預覽用的假資料。一般：8 項獎品抽出 3 項；很多：3 個關卡 45 項，名字和獎品都很長，用來看會不會塞爆 */
function sample(many: boolean): BoardStation[] {
  const prizes = ['頭獎 iPad', '二獎 氣炸鍋', '三獎 吸塵器', '四獎 電影票', '五獎 咖啡機', '六獎 藍牙耳機', '七獎 保溫瓶', '八獎 禮券'];
  const won = [['王小明', '資訊室'], ['李小華', '業務部'], ['陳美玲', '財務部']] as const;
  const station = (id: string, name: string, n: number, done: number): BoardStation => ({
    id, name, draw: false,
    prizes: Array.from({ length: n }, (_, i) => ({
      no: i + 1, name: many ? `${prizes[i % 8]!}（含原廠保固兩年與專人到府安裝）` : prizes[i]!,
      winnerName: i >= done ? null : many && i === 0 ? '歐陽夏侯小明' : won[i % 3]![0],
      winnerDept: i >= done ? null : many ? '智慧座艙事業處軟體研發部' : won[i % 3]![1],
      at: i < done - 1 ? i + 1 : null,
    })),
  });
  return many ? [station('a', '主舞台大獎', 15, 6), station('b', '攤位闖關抽獎', 15, 4), station('c', '廠商贊助加碼獎', 15, 0)] : [station('a', '抽獎', 8, 3)];
}

const REVEAL_HINTS: Record<BoardReveal, string> = {
  none: '有人得獎時大字報換人、清單那張卡片發亮，不打斷畫面。',
  fullscreen: '有人得獎時整個畫面變成恭喜畫面加彩帶，停 8 秒後回到原本的版面；同時多人得獎會依序播放。',
  roll: '先快速跑名字 2.5 秒再停在得獎者，接著顯示恭喜畫面。系統是在存好得獎人或扭蛋登記完成後才知道得獎者，跑名字只是效果。',
};

/** 看板外觀與版面：左邊是元件庫與設定，右邊就是真的看板畫面，直接在上面拖拉排版 */
export function BoardThemeDialog({ eventId, eventName, link, onChange, onClose }: {
  eventId: string; eventName: string; link: BoardLink; onChange: (f: (l: BoardLink) => BoardLink) => void; onClose: () => void;
}) {
  const notify = useNotify();
  const { images, backgrounds } = link;
  const setImages = (f: (ids: string[]) => string[]) => onChange(l => ({ ...l, images: f(l.images) }));
  const setBackgrounds = (f: (ids: string[]) => string[]) => onChange(l => ({ ...l, backgrounds: f(l.backgrounds) }));
  const { now: t, set: setT, setAll, undo, redo, canUndo, canRedo } = useHistory(link.draft ?? link.theme);
  // 最後一次存好的內容；復原回到這一份時也算沒有改過
  const [saved, setSaved] = useState(t);
  const [dropping, setDropping] = useState(false);
  /** 存檔時發現別人先存了：記住原本要做的動作與對方的版本 */
  const [clash, setClash] = useState<{ action: Action; theirs: BoardLink } | null>(null);
  const [tab, setTab] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [demo, setDemo] = useState(0);
  const [many, setMany] = useState(false);
  const stations = useMemo(() => sample(many), [many]);
  const [ratio, setRatio] = useState<'16:9' | '4:3'>('16:9');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // 改過設定後，上一次的錯誤訊息就不準了
  useEffect(() => setError(''), [t]);
  // 復原後那一塊可能已經不在了
  const sel = picked !== null && picked < t.blocks.length ? picked : null;

  const select = (i: number | null) => { setPicked(i); if (i !== null) setTab(0); };
  const setBlocks = (blocks: BoardBlock[], i: number | null, tag?: string) => { setT(x => ({ ...x, blocks }), tag); setPicked(i); };
  const drag = useBoardDrag(t.blocks, (blocks, i) => {
    if (blocks.length > BOARD_BLOCKS_MAX) return notify(`看板最多放 ${BOARD_BLOCKS_MAX} 塊`, 'error');
    setBlocks(blocks, i);
  });
  const add = (type: BoardWidgetType) => {
    if (t.blocks.length >= BOARD_BLOCKS_MAX) return notify(`看板最多放 ${BOARD_BLOCKS_MAX} 塊`, 'error');
    const blocks = autoPlace(t.blocks, type);
    if (!blocks) return notify(`沒有空位放「${WIDGET_LABELS[type]}」，請先把其他塊縮小或刪除`, 'error');
    setBlocks(blocks, blocks.length - 1);
  };
  const remove = (i: number) => setBlocks(t.blocks.filter((_, k) => k !== i), null);
  const template = (id: string) => {
    const r = applyTemplate(t.blocks, id);
    setBlocks(r.blocks, null);
    if (r.dropped) notify(`這個範本放不下，有 ${r.dropped} 塊被拿掉了，可以按「復原」`, 'info');
  };

  const set = <K extends keyof BoardTheme>(key: K, v: BoardTheme[K]) => setT(x => ({ ...x, [key]: v }), key);
  const color = (key: 'bg' | 'primary' | 'accent', label: string) => (
    <TextField type="color" size="small" label={label} value={t[key]} onChange={e => set(key, e.target.value.toUpperCase())}
      sx={{ flex: 1, minWidth: 96 }} slotProps={{ htmlInput: { 'aria-label': label } }} />
  );
  const onImageGone = (id: string) => {
    const left = new Set([...images, ...backgrounds].filter(v => v !== id));
    setImages(x => x.filter(v => v !== id));
    setBackgrounds(x => x.filter(v => v !== id));
    // 同一份設定要換成同一個結果，才分得出有沒有改過
    const done = new Map<BoardTheme, BoardTheme>();
    const clean = (x: BoardTheme) => {
      const v = done.get(x) ?? withImages(x, left);
      done.set(x, v);
      return v;
    };
    setAll(clean);
    setSaved(clean);
  };

  const base = `/events/${encodeURIComponent(eventId)}/board`;
  /** 別人先存過時，讀回對方的版本 */
  const latestIfStale = async (e: unknown) => (e instanceof ApiError && e.code === 'stale' ? await api.get<BoardLink>(base).catch(() => null) : null);
  /** 存草稿或發布；rev 是要蓋掉的版本 */
  const save = async (action: Action, rev = link.rev) => {
    const p = parseBoardTheme(t);
    if (!p.ok) {
      setError(p.message);
      if (p.block !== undefined) select(p.block);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const next = await api.put<BoardLink>(`${base}/${action === 'publish' ? 'theme' : 'draft'}?rev=${rev}`, p.theme);
      onChange(() => next);
      setSaved(t);
      if (action === 'publish') {
        notify('已發布，開著的電視幾秒內會換成新的版面', 'success');
        onClose();
      } else notify('已存成草稿，電視上還是原本的版面', 'success');
    } catch (e) {
      const theirs = await latestIfStale(e);
      if (theirs) setClash({ action, theirs });
      else setError(e instanceof ApiError ? e.message : '無法儲存看板版面');
    } finally {
      setSaving(false);
    }
  };
  /** 換成伺服器上的那一份，可以按復原找回自己的 */
  const take = (l: BoardLink) => {
    const v = l.draft ?? l.theme;
    onChange(() => l);
    setT(() => v);
    setSaved(v);
    setPicked(null);
  };
  const drop = () => {
    api.del<BoardLink>(`${base}/draft?rev=${link.rev}`).then(l => { take(l); notify('已放棄草稿，換回電視上的版面', 'success'); })
      .catch(async e => {
        const theirs = await latestIfStale(e);
        if (theirs) { take(theirs); notify('剛剛有別人改了這個看板，已換成對方的版面。還是要放棄草稿的話請再按一次', 'info'); }
        else setError(e instanceof ApiError ? e.message : '無法放棄草稿');
      });
  };
  const dirty = t !== saved;
  // 重新整理或關分頁時，瀏覽器會先問要不要離開
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);
  const leave = () => (dirty ? setLeaving(true) : onClose());

  return (
    <Dialog open fullScreen
      onClose={() => { if (drag.active()) drag.cancel(); else if (sel !== null) setPicked(null); else leave(); }}
      onKeyDown={e => {
        if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).matches('input, textarea')) return;
        const k = e.key.toLowerCase();
        if (k === 'z' || k === 'y') { e.preventDefault(); if (k === 'y' || e.shiftKey) redo(); else undo(); }
      }}>
      <DialogTitle sx={{ py: 1.5 }}>看板外觀與版面</DialogTitle>
      <Box sx={{ flex: 1, minHeight: 0, display: { xs: 'block', md: 'grid' }, gridTemplateColumns: '392px minmax(0, 1fr)', borderTop: 1, borderBottom: 1, borderColor: 'divider', overflowY: { xs: 'auto', md: 'hidden' } }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, p: 2, bgcolor: 'action.hover', gridColumn: 2, gridRow: 1 }}>
          <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
            <Typography variant="body2" color="text.secondary" sx={{ flex: '1 1 200px' }}>
              拖動可以移位，拉邊框可以改大小，拖到另一塊上面會互換。獎項與得獎人是範例。
            </Typography>
            <Tooltip title="復原（Ctrl+Z）"><span><IconButton aria-label="復原" disabled={!canUndo} onClick={undo}><UndoIcon /></IconButton></span></Tooltip>
            <Tooltip title="重做（Ctrl+Y）"><span><IconButton aria-label="重做" disabled={!canRedo} onClick={redo}><RedoIcon /></IconButton></span></Tooltip>
            <ToggleButtonGroup exclusive size="small" value={many} aria-label="範例資料" onChange={(_, v: boolean | null) => v !== null && setMany(v)}>
              <ToggleButton value={false}>一般資料</ToggleButton>
              <ToggleButton value>很多資料</ToggleButton>
            </ToggleButtonGroup>
            <ToggleButtonGroup exclusive size="small" value={ratio} aria-label="螢幕比例" onChange={(_, v: '16:9' | '4:3' | null) => v && setRatio(v)}>
              <ToggleButton value="16:9">16:9 電視</ToggleButton>
              <ToggleButton value="4:3">4:3 投影機</ToggleButton>
            </ToggleButtonGroup>
          </Stack>
          <Box sx={{ flex: 1, minHeight: 0, containerType: { md: 'size' }, display: 'flex', alignItems: 'center' }}>
            <BoardCanvas ratio={ratio === '16:9' ? 16 / 9 : 4 / 3} blocks={t.blocks} drag={drag} sel={sel} onSelect={select}
              onChange={(blocks, i) => setBlocks(blocks, i, `step${i}`)} onRemove={remove}>
              {/* 換範例資料時重新開始，不會把範例裡的人當成剛得獎播恭喜畫面 */}
              <BoardView key={String(many)} data={{ event: { name: eventName }, rehearsal: false, theme: drag.live ? { ...t, blocks: drag.live.blocks } : t, stations }} preview revealDemo={demo}
                imageUrl={id => `/api/events/${encodeURIComponent(eventId)}/board/images/${id}`} />
            </BoardCanvas>
          </Box>
        </Box>

        <Box sx={{ minWidth: 0, p: 2, overflowY: { md: 'auto' }, borderRight: 1, borderColor: 'divider', gridColumn: 1, gridRow: 1 }}>
          {error && <Alert severity="error" onClose={() => setError('')} sx={{ mb: 1 }}>{error}</Alert>}
          <Tabs value={tab} onChange={(_, v: number) => setTab(v)} variant="fullWidth" sx={{ mb: 2 }}>
            <Tab label="元件" />
            <Tab label="外觀" />
            <Tab label="有人得獎時" />
          </Tabs>
          {tab === 0 && (sel === null
            ? <Stack spacing={3}><WidgetLibrary drag={drag} onAdd={add} /><TemplatePicker onPick={template} /></Stack>
            : <BlockPanel key={sel} i={sel} t={t} setT={setT} eventId={eventId} images={images} setImages={setImages} onImageGone={onImageGone} setError={setError} busy={uploading} setBusy={setUploading}
                onBack={() => setPicked(null)} onRemove={() => remove(sel)} />)}
          {tab === 1 && (
            <Stack spacing={2} sx={{ pt: 1 }}>
              <TextField select size="small" label="主題" value={t.preset} onChange={e => { const preset = e.target.value as BoardPreset; setT(x => ({ ...x, preset, ...colors(presetTheme(preset)) })); }}>
                {(Object.keys(BOARD_PRESETS) as BoardPreset[]).map(p => <MenuItem key={p} value={p}>{BOARD_PRESETS[p].label}</MenuItem>)}
              </TextField>
              <Stack direction="row" spacing={1}>
                {color('bg', '背景色')}
                {color('primary', '大字報')}
                {color('accent', '清單')}
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ mt: '4px !important' }}>
                文字顏色會依底色自動調整，不會出現看不清楚的字。
              </Typography>
              <Button size="small" onClick={() => setT(x => ({ ...x, ...colors(presetTheme(x.preset)) }))} sx={{ alignSelf: 'flex-start' }}>恢復主題預設顏色</Button>
              <BoardBackgroundFields value={t.background} onChange={(background, tag) => setT(x => ({ ...x, background }), tag)}
                eventId={eventId} backgrounds={backgrounds} setBackgrounds={setBackgrounds} onImageGone={onImageGone} setError={setError} busy={uploading} setBusy={setUploading} />
              <Typography variant="body2" sx={{ fontWeight: 700 }}>字體大小</Typography>
              <ToggleButtonGroup exclusive size="small" fullWidth value={t.scale} onChange={(_, v: BoardScale | null) => v && set('scale', v)}>
                <ToggleButton value="normal">一般</ToggleButton>
                <ToggleButton value="large">加大（遠距離觀看）</ToggleButton>
              </ToggleButtonGroup>
              <FormControlLabel control={<Switch checked={t.showDept} onChange={e => set('showDept', e.target.checked)} />} label="顯示得獎人部門" />
              <FormControlLabel control={<Switch checked={t.showPending} onChange={e => set('showPending', e.target.checked)} />} label="標示還沒領獎的人（待領獎）" />
            </Stack>
          )}
          {tab === 2 && (
            <Stack spacing={2} sx={{ pt: 1 }}>
              <ToggleButtonGroup exclusive size="small" fullWidth value={t.reveal} onChange={(_, v: BoardReveal | null) => v && set('reveal', v)}>
                {(Object.keys(REVEAL_LABELS) as BoardReveal[]).map(r => <ToggleButton key={r} value={r}>{REVEAL_LABELS[r]}</ToggleButton>)}
              </ToggleButtonGroup>
              <Typography variant="caption" color="text.secondary">{REVEAL_HINTS[t.reveal]}</Typography>
              <Button variant="outlined" disabled={t.reveal === 'none'} onClick={() => setDemo(n => n + 1)} sx={{ alignSelf: 'flex-start' }}>
                在預覽播一次
              </Button>
            </Stack>
          )}
        </Box>
      </Box>
      <DialogActions sx={{ flexWrap: 'wrap', rowGap: 1 }}>
        <Typography variant="body2" color="text.secondary" sx={{ mr: 'auto', pl: 1 }}>
          {uploading ? '圖片上傳中，等一下再存檔。' : dirty ? '有還沒儲存的調整。' : link.draft ? '這是草稿，電視上還是原本的版面。' : '跟電視上的版面一樣。'}
        </Typography>
        {link.draft && <Button color="error" disabled={saving} onClick={() => setDropping(true)}>放棄草稿</Button>}
        <Button onClick={leave}>關閉</Button>
        <Button variant="outlined" onClick={() => void save('draft')} disabled={saving || uploading || !dirty}>儲存草稿</Button>
        <Button variant="contained" onClick={() => void save('publish')} disabled={saving || uploading || (!dirty && !link.draft)}>發布到電視</Button>
      </DialogActions>
      <ConfirmDialog open={leaving} title="還沒有儲存" body="剛才的調整還沒有儲存，離開後會不見。想留著可以先按「儲存草稿」，電視不會變。" confirmText="不儲存，離開" danger
        onClose={() => setLeaving(false)} onConfirm={onClose} />
      <ConfirmDialog open={dropping} title="放棄草稿" body="草稿會刪掉，畫面換回電視上正在用的版面。" confirmText="放棄草稿" danger
        onClose={() => setDropping(false)} onConfirm={drop} />
      <Dialog open={clash !== null} onClose={() => setClash(null)} maxWidth="xs" fullWidth>
        <DialogTitle>剛剛有別人改了這個看板</DialogTitle>
        <DialogContent><Typography>你的調整還沒有存。要用你的蓋掉對方的，還是先看對方的版面？看了之後可以按「復原」回到你的。</Typography></DialogContent>
        <DialogActions>
          <Button onClick={() => setClash(null)}>取消</Button>
          <Button onClick={() => { take(clash!.theirs); setClash(null); }}>看對方的</Button>
          <Button variant="contained" onClick={() => { const { action, theirs } = clash!; setClash(null); void save(action, theirs.rev); }}>用我的{clash?.action === 'publish' ? '發布' : '存草稿'}</Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}
