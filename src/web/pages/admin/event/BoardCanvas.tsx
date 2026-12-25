import { Box } from '@mui/material';
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import {
  GRID_COLS, GRID_ROWS, WIDGET_LABELS, moveBlock, placeWidget, resizeBlock, tooSmall,
  type BoardBlock, type BoardWidgetType, type GridRect, type ResizeDir,
} from '../../../../shared/board-layout';

type Target = { kind: 'move'; i: number } | { kind: 'size'; i: number; dir: ResizeDir } | { kind: 'new'; type: BoardWidgetType };

interface Live {
  /** 放得下時預覽直接畫這份，放不下時維持原樣 */
  blocks: BoardBlock[];
  /** 放開後會落在哪裡 */
  rect: GridRect;
  ok: boolean;
}

/** 移動超過這麼多 px 才算拖動，避免點一下就移位 */
const DRAG_PX = 5;

/** 拖動、改大小、從元件庫拖進來共用。拖動中只改 live，放開才呼叫 commit */
export function useBoardDrag(blocks: BoardBlock[], commit: (blocks: BoardBlock[], i: number) => void) {
  const canvas = useRef<HTMLDivElement>(null);
  const from = useRef<{ target: Target; x: number; y: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [live, setLive] = useState<Live | null>(null);

  const begin = (e: PointerEvent<HTMLElement>, target: Target) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragged.current = false;
    from.current = { target, x: e.clientX, y: e.clientY, moved: false };
  };
  const cancel = () => { from.current = null; setLive(null); };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const s = from.current;
    if (!s || !canvas.current) return;
    if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_PX) return;
    s.moved = dragged.current = true;
    const box = canvas.current.getBoundingClientRect();
    const cw = box.width / GRID_COLS;
    const ch = box.height / GRID_ROWS;
    const dx = Math.round((e.clientX - s.x) / cw);
    const dy = Math.round((e.clientY - s.y) / ch);
    const cell = { x: Math.floor((e.clientX - box.left) / cw), y: Math.floor((e.clientY - box.top) / ch) };
    const { target } = s;
    if (target.kind === 'size') {
      const next = resizeBlock(blocks, target.i, target.dir, dx, dy);
      setLive({ blocks: next, rect: next[target.i]!, ok: true });
      return;
    }
    if (target.kind === 'new') {
      // 還在元件庫裡、沒拖到畫面上
      if (cell.x < 0 || cell.y < 0 || cell.x >= GRID_COLS || cell.y >= GRID_ROWS) { setLive(null); return; }
      const r = placeWidget(blocks, target.type, cell.x, cell.y);
      setLive({ blocks: r.blocks ?? blocks, rect: r.rect, ok: !!r.blocks });
      return;
    }
    const b = blocks[target.i]!;
    const r = moveBlock(blocks, target.i, b.x + dx, b.y + dy, cell);
    setLive({ blocks: r.blocks ?? blocks, rect: r.rect, ok: !!r.blocks });
  };
  const onPointerUp = () => {
    const s = from.current;
    if (s?.moved && live?.ok) commit(live.blocks, s.target.kind === 'new' ? live.blocks.length - 1 : s.target.i);
    cancel();
  };

  return {
    canvas, live, begin, cancel,
    /** 正在按住拖動 */
    active: () => !!from.current?.moved,
    /** 拖完放開時瀏覽器還會送一次 click，用這個分辨 */
    wasDrag: () => { const d = dragged.current; dragged.current = false; return d; },
    handlers: { onPointerMove, onPointerUp, onPointerCancel: cancel },
  };
}
export type BoardDrag = ReturnType<typeof useBoardDrag>;

const pct = (r: GridRect) => ({
  left: `${(r.x / GRID_COLS) * 100}%`, top: `${(r.y / GRID_ROWS) * 100}%`, width: `${(r.w / GRID_COLS) * 100}%`, height: `${(r.h / GRID_ROWS) * 100}%`,
});
const HANDLES: [ResizeDir, object, string][] = [
  ['nw', { left: 0, top: 0 }, 'nwse-resize'], ['n', { left: '50%', top: 0 }, 'ns-resize'], ['ne', { left: '100%', top: 0 }, 'nesw-resize'],
  ['w', { left: 0, top: '50%' }, 'ew-resize'], ['e', { left: '100%', top: '50%' }, 'ew-resize'],
  ['sw', { left: 0, top: '100%' }, 'nesw-resize'], ['s', { left: '50%', top: '100%' }, 'ns-resize'], ['se', { left: '100%', top: '100%' }, 'nwse-resize'],
];
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export const blockLabel = (b: BoardBlock) => WIDGET_LABELS[b.widgets[0]!.type] + (b.widgets.length > 1 ? `＋${b.widgets.length - 1}` : '');

/** 預覽畫面加上可以拖拉的外框。children 是看板本體，格線與外框疊在上面，位置一定對得上 */
export function BoardCanvas({ ratio, blocks, drag, sel, onSelect, onChange, onRemove, children }: {
  ratio: number;
  blocks: BoardBlock[];
  drag: BoardDrag;
  sel: number | null;
  onSelect: (i: number | null) => void;
  onChange: (blocks: BoardBlock[], i: number) => void;
  onRemove: (i: number) => void;
  children: ReactNode;
}) {
  const { live } = drag;
  const shown = live?.blocks ?? blocks;
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const dir = ARROWS[e.key];
    if (dir) {
      e.preventDefault();
      const [dx, dy] = dir;
      const next = e.shiftKey ? resizeBlock(blocks, i, dx ? 'e' : 's', dx, dy) : moveBlock(blocks, i, blocks[i]!.x + dx, blocks[i]!.y + dy).blocks;
      if (next) onChange(next, i);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onRemove(i);
    }
  };

  return (
    <Box sx={{ position: 'relative', aspectRatio: ratio, overflow: 'hidden', border: 1, borderColor: 'divider', borderRadius: 1, width: { xs: '100%', md: `min(100%, 100cqh * ${ratio})` }, mx: 'auto' }}>
      {children}
      <Box ref={drag.canvas} onPointerDown={() => onSelect(null)} sx={{ position: 'absolute', inset: 0 }}>
        {live && (
          <Box aria-hidden sx={{
            position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0.35,
            backgroundImage: 'linear-gradient(to right, #1976d2 1px, transparent 1px), linear-gradient(to bottom, #1976d2 1px, transparent 1px)',
            backgroundSize: `calc(100% / ${GRID_COLS}) calc(100% / ${GRID_ROWS})`,
          }} />
        )}
        {shown.map((b, i) => {
          const on = i === sel;
          const small = tooSmall(b);
          return (
            <Box key={i} role="button" tabIndex={0} aria-pressed={on}
              aria-label={`${blockLabel(b)}，第 ${b.x + 1} 欄第 ${b.y + 1} 列，寬 ${b.w} 格、高 ${b.h} 格`}
              onFocus={() => onSelect(i)} onKeyDown={e => onKeyDown(e, i)}
              onPointerDown={e => { onSelect(i); drag.begin(e, { kind: 'move', i }); }} {...drag.handlers}
              sx={{
                position: 'absolute', ...pct(b), cursor: 'move', touchAction: 'none', outline: 'none', boxSizing: 'border-box',
                border: on ? '2px solid #1976d2' : '1px dashed transparent', boxShadow: on ? '0 0 0 1px #fff, inset 0 0 0 1px #fff' : undefined, zIndex: on ? 2 : 1,
                '&:hover': on ? undefined : { border: '1px dashed #1976d2', bgcolor: '#1976d214' }, '&:hover > .name': { display: 'block' },
              }}>
              <Box className="name" sx={{
                display: on || small ? 'block' : 'none', position: 'absolute', ...(on && b.y > 0 ? { left: -2, bottom: '100%', mb: '2px' } : { left: 6, top: 6 }), px: 0.75, borderRadius: 0.5, fontSize: 12, lineHeight: '18px', fontWeight: 700, whiteSpace: 'nowrap',
                bgcolor: small ? 'warning.main' : '#1976d2', color: small ? 'warning.contrastText' : '#fff', pointerEvents: 'none',
              }}>
                {blockLabel(b)}{small && '：太小，字可能看不清楚'}
              </Box>
              {/* 拖動中只隱藏不移除：拿掉元素會收不到後續的滑鼠事件 */}
              {on && HANDLES.map(([dir, pos, cursor]) => (
                <Box key={dir} data-dir={dir} onPointerDown={e => drag.begin(e, { kind: 'size', i, dir })} {...drag.handlers}
                  sx={{ position: 'absolute', ...pos, width: 22, height: 22, m: '-11px', cursor, touchAction: 'none', opacity: live ? 0 : 1, display: 'grid', placeItems: 'center',
                    '&::after': { content: '""', width: 10, height: 10, bgcolor: '#fff', border: '2px solid #1976d2', borderRadius: '2px' } }} />
              ))}
            </Box>
          );
        })}
        {live && (
          <Box data-testid="drop" data-ok={live.ok} sx={{
            position: 'absolute', ...pct(live.rect), zIndex: 3, pointerEvents: 'none', borderRadius: 1,
            border: '3px solid', borderColor: live.ok ? 'success.main' : 'error.main', bgcolor: live.ok ? '#2e7d3226' : '#d32f2f40',
          }} />
        )}
      </Box>
    </Box>
  );
}
