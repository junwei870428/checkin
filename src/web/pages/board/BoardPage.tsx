import FullscreenIcon from '@mui/icons-material/Fullscreen';
import { Box, Button, Chip, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { BOARD_LIVE_POLL_MS, BOARD_POLL_MS, DEFAULT_BOARD_THEME, type BoardData, type BoardStation } from '../../../shared/board';
import { BOARD_LAYOUTS, ZONE_AREAS, type BoardLayoutId, type BoardReveal, type BoardZone } from '../../../shared/board-layout';
import { prizeLines } from '../../../shared/checkin';
import { Widget, type WidgetData } from './BoardWidgets';
import { f, Pal, palette, Stacked, usePal, useStacked } from './palette';
import { nextQueue, trackWinners, type Claim, type Winner, type WinnerLog } from './winners';

// 電視用的得獎看板：不用登入；伺服器有新的得獎紀錄會馬上通知，通知連不上時每 3 秒檢查一次，資料有變才重新下載
// 版型、元件與外觀由承辦人在「得獎看板 → 外觀設定」調整；文字色會依底色自動換成看得清楚的顏色，全部純色不用漸層

// 所有尺寸都照 1920×1080 排，再整張等比縮放到實際螢幕，所以每台電視跟後台預覽都長一樣
const DESIGN_W = 1920;
const DESIGN_H = 1080;
/** 螢幕比這個窄（手機）就不縮放，改成各區塊直向排列、可以捲動 */
const STACK_BELOW = 900;

const ROLL_MS = 2500;
const SHOW_MS = 8000;

export default function BoardPage() {
  const { token = '' } = useParams();
  const [data, setData] = useState<BoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [catchUp, setCatchUp] = useState(false);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    let etag: string | null = null;
    let loading = false;
    let again = false;
    let live = false;
    let missed = false;
    const load = async () => {
      // 讀取中又收到通知就讀完再讀一次，不同時發兩個請求
      if (loading) { again = true; return; }
      loading = true;
      clearTimeout(timer);
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (etag) headers['If-None-Match'] = etag;
        const res = await fetch(`/api/board/${encodeURIComponent(token)}`, { headers, cache: 'no-store' });
        // 304：沒有新的得獎紀錄，沿用畫面上的資料
        const body = res.status === 304 ? null : await res.json().catch(() => null);
        if (stop) return;
        if (res.status === 404) {
          setError((body as { error?: { message?: string } } | null)?.error?.message ?? '看板連結無效');
          stop = true;
          ws?.close();
          return;
        }
        if (res.status !== 304) {
          if (!res.ok) throw new Error(String(res.status));
          setData(body as BoardData);
          setCatchUp(missed);
          etag = res.headers.get('ETag');
        }
        missed = false;
        setOffline(false);
      } catch {
        missed = true;
        if (!stop) setOffline(true);
      }
      loading = false;
      if (stop) return;
      if (again) { again = false; void load(); return; }
      // 有即時通知時只偶爾檢查（活動時間等設定變更、漏掉通知時補救），沒有通知或剛讀取失敗時每 3 秒檢查
      timer = setTimeout(load, live && !missed ? BOARD_LIVE_POLL_MS : BOARD_POLL_MS);
    };

    let ws: WebSocket | null = null;
    let ping: ReturnType<typeof setInterval>;
    let retry: ReturnType<typeof setTimeout>;
    let backoff = 1000;
    const connect = () => {
      if (stop) return;
      const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/board/${encodeURIComponent(token)}/live`);
      ws = s;
      s.onopen = () => {
        live = true;
        backoff = 1000;
        // 連上前可能漏掉通知，先讀一次
        void load();
        ping = setInterval(() => s.send('ping'), 30_000);
      };
      s.onmessage = e => { if (e.data === 'changed') void load(); };
      s.onclose = () => {
        clearInterval(ping);
        if (ws !== s) return;
        live = false;
        ws = null;
        if (stop) return;
        // 斷線後馬上檢查一次，之後回到每 3 秒，不等原本排好的 30 秒
        void load();
        retry = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 30_000);
      };
    };
    void load();
    connect();
    return () => { stop = true; clearTimeout(timer); clearTimeout(retry); clearInterval(ping); ws?.close(); };
  }, [token]);

  const title = data ? data.theme.title || data.event.name : '';
  useEffect(() => {
    const prev = document.title;
    document.title = title ? `${title}｜得獎看板` : '得獎看板';
    return () => { document.title = prev; };
  }, [title]);

  if (data) return <BoardView data={data} offline={offline} catchUp={catchUp} imageUrl={id => `/api/board/${encodeURIComponent(token)}/images/${id}`} />;
  const pal = palette(DEFAULT_BOARD_THEME);
  return (
    <Pal.Provider value={pal}>
      <Screen bunting>
        {error
          ? <Typography sx={{ fontSize: 40, fontWeight: 900, color: pal.title, m: 'auto', textAlign: 'center', px: 4 }}>{error}</Typography>
          : <Typography sx={{ fontSize: 32, fontWeight: 700, m: 'auto', opacity: 0.7 }}>載入中…</Typography>}
      </Screen>
    </Pal.Provider>
  );
}

/**
 * 看板畫面本體；外觀設定的預覽也用這個（preview 時不藏滑鼠、不顯示全螢幕按鈕）。
 * catchUp 表示這份資料是斷線後補上的，裡面新出現的得獎人不補播恭喜畫面。
 * revealDemo 每次改變就用最新得獎者播一次揭曉效果，給預覽用。
 */
export function BoardView({ data, offline = false, catchUp = false, preview = false, imageUrl, revealDemo = 0 }: {
  data: BoardData; offline?: boolean; catchUp?: boolean; preview?: boolean; imageUrl: (id: string) => string; revealDemo?: number;
}) {
  const t = data.theme;
  const pal = palette(t);
  const { s } = pal;
  const all: Claim[] = data.stations.flatMap(st => st.prizes.map(p => ({ ...p, stationName: st.name, draw: st.draw, key: `${st.id}:${p.no}` })));
  const [seen, setSeen] = useState<WinnerLog | null>(null);
  const log = trackWinners(seen, all, catchUp);
  useEffect(() => setSeen(log), [data.stations]);
  const { winners } = log;
  const d: WidgetData = { winners, all, latest: winners[0] ?? null, multi: data.stations.length > 1, showDept: t.showDept, stations: data.stations, imageUrl };

  return (
    <Pal.Provider value={pal}>
      <Screen bunting={t.bunting} preview={preview} cover={<Reveal mode={t.reveal} log={log} stations={data.stations} showDept={t.showDept} demo={revealDemo} />}>
        <Header>
          {t.logo && <Box component="img" src={t.logo} alt="" sx={{ height: f(64, s), maxWidth: 280, objectFit: 'contain', flexShrink: 0 }} />}
          <Title title={t.title || data.event.name} subtitle={t.subtitle} />
          {data.rehearsal && <Chip label="演練" sx={{ bgcolor: pal.pill, color: pal.pillText, fontWeight: 900, fontSize: 22, height: 44, px: 1 }} />}
          {offline && <Chip label="連線中斷，重試中" sx={{ bgcolor: pal.primary, color: pal.heroText, fontWeight: 700, fontSize: 18, height: 40 }} />}
          <Typography sx={{ fontSize: f(24, s), fontWeight: 700, whiteSpace: 'nowrap' }}>
            已抽出 <Box component="span" sx={{ color: pal.title }}>{winners.length}</Box> / {all.length} 項
          </Typography>
          {!preview && <FullscreenButton />}
        </Header>
        <Zones layout={t.layout} zones={t.zones} d={d} />
        {t.ticker && <Ticker text={t.ticker} />}
      </Screen>
    </Pal.Provider>
  );
}

function Header({ children }: { children: ReactNode }) {
  const stacked = useStacked();
  return <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: stacked ? 'wrap' : 'nowrap', gap: 2, px: stacked ? 2 : 4, py: 2 }}>{children}</Box>;
}

function Title({ title, subtitle }: { title: string; subtitle: string }) {
  const pal = usePal();
  const stacked = useStacked();
  return (
    <Box sx={{ flex: stacked ? '1 1 100%' : 1, minWidth: 0 }}>
      <Typography noWrap={!stacked} sx={{ fontSize: f(38, pal.s), fontWeight: 900, color: pal.title, lineHeight: 1.25 }}>{title}</Typography>
      {subtitle && <Typography sx={{ fontSize: f(22, pal.s), fontWeight: 700, color: pal.ink, opacity: 0.85, lineHeight: 1.4 }}>{subtitle}</Typography>}
    </Box>
  );
}

function Zones({ layout, zones, d }: { layout: BoardLayoutId; zones: BoardZone[]; d: WidgetData }) {
  const stacked = useStacked();
  const lay = BOARD_LAYOUTS[layout];
  return (
    <Box sx={{
      minHeight: 0, display: 'grid', gap: 3, pb: 3,
      ...(stacked
        ? { flex: '0 0 auto', px: 2, gridTemplateColumns: '1fr' }
        : { flex: '1 1 0', px: 4, gridTemplateColumns: lay.cols, gridTemplateRows: lay.rows, gridTemplateAreas: lay.areas }),
    }}>
      {zones.map((z, i) => <Zone key={i} area={ZONE_AREAS[i]!} zone={z} d={d} />)}
    </Box>
  );
}

/** 一個區塊：多個元件時每隔 zone.seconds 秒換下一個 */
function Zone({ area, zone, d }: { area: string; zone: BoardZone; d: WidgetData }) {
  const stacked = useStacked();
  const [i, setI] = useState(0);
  // 沒有圖片的圖片輪播跳過
  const widgets = zone.widgets.filter(w => w.type !== 'images' || w.ids.length > 0);
  const n = widgets.length;
  useEffect(() => {
    setI(0);
    if (n < 2) return;
    const t = setInterval(() => setI(x => (x + 1) % n), zone.seconds * 1000);
    return () => clearInterval(t);
  }, [n, zone.seconds]);
  const w = widgets[i % Math.max(n, 1)];
  return (
    <Box sx={{ ...(stacked ? { height: '70vh' } : { gridArea: area }), minHeight: 0, minWidth: 0, containerType: 'size', position: 'relative', overflow: 'hidden' }}>
      {w && <Box key={i} sx={{ position: 'absolute', inset: 0 }}><Widget w={w} d={d} hold={n > 1 ? zone.seconds : null} /></Box>}
      {n > 1 && (
        <Box aria-hidden sx={{ position: 'absolute', right: 16, bottom: 10, display: 'flex', gap: 0.75 }}>
          {widgets.map((_, k) => <Dot key={k} on={k === i % n} />)}
        </Box>
      )}
    </Box>
  );
}

function Dot({ on }: { on: boolean }) {
  const pal = usePal();
  return <Box sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: pal.accent, opacity: on ? 1 : 0.3 }} />;
}

/** 底部跑馬燈：文字從右往左跑，長度越長跑越久，速度固定 */
function Ticker({ text }: { text: string }) {
  const pal = usePal();
  const run = keyframes`from { transform: translateX(0) } to { transform: translateX(-100%) }`;
  return (
    <Box sx={{ flexShrink: 0, bgcolor: pal.primary, color: pal.heroText, overflow: 'hidden', whiteSpace: 'nowrap', py: 1.25 }}>
      <Box component="span" sx={{
        display: 'inline-block', pl: '100%', fontSize: f(30, pal.s), fontWeight: 900,
        animation: `${run} ${Math.max(12, text.length * 0.45 + 10)}s linear infinite`,
      }}>{text}</Box>
    </Box>
  );
}

const fall = keyframes`from { transform: translateY(-10cqh) rotate(0deg) } to { transform: translateY(110cqh) rotate(720deg) }`;
const zoom = keyframes`0% { transform: scale(.6); opacity: 0 } 70% { transform: scale(1.06); opacity: 1 } 100% { transform: scale(1) }`;
const CONFETTI = Array.from({ length: 48 }, (_, i) => ({ left: (i * 37) % 100, delay: (i % 12) * 0.25, dur: 3 + (i % 5) * 0.6, size: 10 + (i % 4) * 4 }));

/** 有人新得獎時全螢幕顯示；同時多人得獎就依序播。mode 是 none 時不打斷 */
function Reveal({ mode, log, stations, showDept, demo }: { mode: BoardReveal; log: WinnerLog; stations: BoardStation[]; showDept: boolean; demo: number }) {
  const { winners } = log;
  const [queue, setQueue] = useState<Winner[]>([]);

  // 每收到一份新資料更新一次
  useEffect(() => setQueue(q => (mode === 'none' ? [] : nextQueue(q, log))), [stations]);

  useEffect(() => {
    // 複製一份，播放中再按也會從頭播
    if (demo && winners[0]) setQueue([{ ...winners[0] }]);
  }, [demo]);

  const cur = queue[0];
  const roll = mode === 'roll';
  useEffect(() => {
    if (!cur) return;
    const t = setTimeout(() => setQueue(q => q.slice(1)), (roll ? ROLL_MS : 0) + SHOW_MS);
    return () => clearTimeout(t);
  }, [cur]);
  if (!cur || mode === 'none') return null;
  return <RevealCard key={`${cur.key}:${cur.winnerName}:${demo}`} claim={cur} roll={roll} showDept={showDept} names={winners.map(w => w.winnerName)} />;
}

function RevealCard({ claim, roll, showDept, names }: { claim: Winner; roll: boolean; showDept: boolean; names: string[] }) {
  const pal = usePal();
  const [rolling, setRolling] = useState(roll);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!roll) return;
    const t = setInterval(() => setN(x => x + 1), 80);
    const end = setTimeout(() => { clearInterval(t); setRolling(false); }, ROLL_MS);
    return () => { clearInterval(t); clearTimeout(end); };
  }, [roll]);
  // 名字不夠多時用問號湊，看起來還在跑
  const pool = names.length >= 3 ? names : [...names, '？？？', '？ ？ ？'];
  const lines = prizeLines(claim);
  return (
    <Box sx={{
      position: 'absolute', inset: 0, zIndex: 10, bgcolor: pal.primary, color: pal.heroText, overflow: 'hidden', containerType: 'size',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: '3cqh',
    }}>
      {!rolling && CONFETTI.map((c, i) => (
        <Box key={i} aria-hidden sx={{
          position: 'absolute', top: 0, left: `${c.left}%`, width: c.size, height: c.size * 0.6, bgcolor: pal.flags[i % pal.flags.length],
          animation: `${fall} ${c.dur}s linear ${c.delay}s infinite`, transform: 'translateY(-10cqh)',
        }} />
      ))}
      <Box sx={{ bgcolor: pal.pill, color: pal.pillText, fontSize: 'min(48px, 6cqh)', fontWeight: 900, px: 5, py: 1, borderRadius: 999 }}>
        {rolling ? '抽獎中…' : '恭喜得獎'}
      </Box>
      <Typography sx={{ fontSize: 'min(72px, 8cqh, 6cqw)', fontWeight: 900, lineHeight: 1.25 }}>
        {lines.slice(0, -1).join(' ')} <Box component="span" sx={{ color: pal.heroAccent }}>{lines.at(-1)}</Box>
      </Typography>
      <Typography key={rolling ? 'r' : 'w'} sx={{
        fontSize: 'min(260px, 26cqh, 20cqw)', fontWeight: 900, lineHeight: 1.05, overflowWrap: 'anywhere',
        animation: rolling ? undefined : `${zoom} .8s ease-out`, opacity: rolling ? 0.85 : 1,
      }}>
        {rolling ? pool[n % pool.length] : claim.winnerName}
      </Typography>
      {!rolling && showDept && claim.winnerDept && <Typography sx={{ fontSize: 'min(64px, 7cqh)', fontWeight: 700, color: pal.heroSub }}>{claim.winnerDept}</Typography>}
    </Box>
  );
}

/** 整個畫面。cover 蓋在最上面（全螢幕恭喜），跟著畫面一起縮放 */
function Screen({ children, cover, bunting, preview = false }: { children: ReactNode; cover?: ReactNode; bunting: boolean; preview?: boolean }) {
  const pal = usePal();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const stacked = !preview && !!size && size.w < STACK_BELOW;
  // 短邊對齊 1920×1080，長邊多出來的部分讓版面延伸，不留黑邊
  const k = size ? Math.min(size.w / DESIGN_W, size.h / DESIGN_H) : 0;
  return (
    <Box ref={ref} sx={{ position: preview ? 'absolute' : 'fixed', inset: 0, overflow: 'hidden', bgcolor: pal.bg, color: pal.ink, cursor: preview ? 'default' : 'none' }}>
      {size && k > 0 && (
        <Stacked.Provider value={stacked}>
          <Box sx={stacked
            ? { height: '100%', overflowX: 'hidden', overflowY: 'auto', display: 'flex', flexDirection: 'column' }
            : { width: size.w / k, height: size.h / k, display: 'flex', flexDirection: 'column' }}
            style={stacked ? undefined : { transform: `scale(${k})`, transformOrigin: 'top left' }}>
            {bunting && <Bunting />}
            {children}
            {!stacked && cover}
          </Box>
          {stacked && cover}
        </Stacked.Provider>
      )}
    </Box>
  );
}

/** 頂端一整排倒三角彩旗，四個顏色輪流 */
function Bunting() {
  const { flags } = usePal();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="40">${flags.map((c, i) => `<path d="M${i * 60 + 2} 0h56l-28 40z" fill="${c}"/>`).join('')}</svg>`;
  return <Box aria-hidden sx={{ flexShrink: 0, height: 40, backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`, backgroundRepeat: 'repeat-x' }} />;
}

function FullscreenButton() {
  const pal = usePal();
  const [full, setFull] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  if (full || !document.documentElement.requestFullscreen) return null;
  return (
    <Button variant="outlined" startIcon={<FullscreenIcon />} onClick={() => void document.documentElement.requestFullscreen().catch(() => {})}
      sx={{ minHeight: 44, px: 2, color: pal.cardInk, bgcolor: '#fff', border: `2px solid ${pal.cardInk}`, borderRadius: '10px', fontWeight: 700, fontSize: 18, cursor: 'pointer', '&:hover': { bgcolor: '#fff', border: `2px solid ${pal.cardInk}` } }}>
      全螢幕
    </Button>
  );
}
