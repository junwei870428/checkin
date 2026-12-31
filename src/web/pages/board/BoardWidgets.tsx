import { Box, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { encode } from 'uqr';
import type { BoardStation } from '../../../shared/board';
import type { BoardWidget } from '../../../shared/board-layout';
import { prizeLines } from '../../../shared/checkin';
import { f, usePal, useStacked } from './palette';
import type { Claim, Winner } from './winners';

// 看板上的各種元件。每一塊都是 CSS container，字級用 cqh／cqw 跟著那一塊的大小縮放；字太多時再由 Fit 縮小或自動捲動，不會被切掉

export interface WidgetData {
  /** 已經有得獎人的獎項，最新的在最前面 */
  winners: Winner[];
  all: Claim[];
  latest: Winner | null;
  multi: boolean;
  showDept: boolean;
  showPending: boolean;
  stations: BoardStation[];
  imageUrl: (id: string) => string;
  /** 看板標題，沒填時是活動名稱 */
  title: string;
  subtitle: string;
  logo: string | null;
}

const pop = keyframes`0% { transform: scale(.9); opacity: 0 } 60% { transform: scale(1.02); opacity: 1 } 100% { transform: scale(1) }`;
const fade = keyframes`from { opacity: 0 } to { opacity: 1 }`;

/** 每 ms 毫秒更新一次的目前時間 */
function useNow(ms: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** 內容放不下時字最多縮到原本的幾倍 */
const MIN_FIT = 0.35;
/** 字級：取 px 與各個相對長度裡最小的，再乘上 Fit 算出來的縮小倍率 */
const fs = (px: number, ...rel: string[]) => `calc(min(${[`${px}px`, ...rel].join(', ')}) * var(--fit, 1))`;

/** 直向置中的內容；放不下時把裡面的字（用 fs 設定的）一起縮小到放得下 */
function Fit({ gap, left = false, children }: { gap: string; left?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const fit = useRef(() => {
    const el = ref.current;
    // 元件剛被換掉時還可能收到最後一次大小變更
    if (!el) return;
    for (let k = 1; ; k = Math.max(MIN_FIT, k * 0.94)) {
      el.style.setProperty('--fit', String(k));
      if (k === MIN_FIT || (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)) return;
    }
  });
  // 文字或格子大小改變時都重算
  useLayoutEffect(() => fit.current());
  useEffect(() => {
    const ro = new ResizeObserver(() => fit.current());
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  return (
    <Box ref={ref} sx={{
      width: '100%', height: '100%', minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column',
      alignItems: left ? 'flex-start' : 'center', justifyContent: 'safe center', textAlign: left ? 'left' : 'center', gap,
    }}>
      {children}
    </Box>
  );
}

/** hold：跟其他元件輪流顯示時每次停幾秒；單獨顯示是 null */
export function Widget({ w, d, hold }: { w: BoardWidget; d: WidgetData; hold: number | null }) {
  switch (w.type) {
    case 'title': return <Title d={d} center={w.align === 'center'} />;
    case 'count': return <Count done={d.winners.length} total={d.all.length} />;
    case 'bunting': return <Bunting />;
    case 'ticker': return <Ticker text={w.text} />;
    case 'hero': return <Hero claim={d.latest} multi={d.multi} showDept={d.showDept} />;
    case 'list': return <PrizeList d={d} hold={hold} />;
    case 'stats': return <Stats stations={d.stations} hold={hold} />;
    case 'clock': return <Clock />;
    case 'countdown': return <Countdown label={w.label} at={w.at} done={w.done} />;
    case 'notice': return <Notice title={w.title} text={w.text} />;
    case 'qr': return <Qr url={w.url} caption={w.caption} />;
    case 'images': return <Images ids={w.ids} seconds={w.seconds} url={d.imageUrl} />;
  }
}

/** Logo、標題與副標題，排成一列靠左或置中 */
function Title({ d, center }: { d: WidgetData; center: boolean }) {
  const pal = usePal();
  const { s } = pal;
  return (
    <Box sx={{ height: '100%', display: 'flex', justifyContent: center ? 'center' : 'flex-start' }}>
      <Box sx={{ minWidth: 0, height: '100%', boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: '2cqw', borderRadius: '16px', bgcolor: pal.plate, px: pal.plate && 3 }}>
        {d.logo && <Box component="img" src={d.logo} alt="" sx={{ height: '80%', maxWidth: '30cqw', objectFit: 'contain', flexShrink: 0 }} />}
        <Box sx={{ minWidth: 0, height: '100%' }}>
          <Fit gap="0px" left={!center}>
            <Typography sx={{ fontSize: fs(f(200, s), `${40 * s}cqh`), fontWeight: 900, color: pal.title, lineHeight: 1.25, whiteSpace: 'nowrap' }}>{d.title}</Typography>
            {d.subtitle && <Typography sx={{ fontSize: fs(f(120, s), `${23 * s}cqh`), fontWeight: 700, color: pal.ink, opacity: 0.85, lineHeight: 1.4, whiteSpace: 'nowrap' }}>{d.subtitle}</Typography>}
          </Fit>
        </Box>
      </Box>
    </Box>
  );
}

function Count({ done, total }: { done: number; total: number }) {
  const pal = usePal();
  return (
    <Fit gap="0px">
      <Typography sx={{ fontSize: fs(f(120, pal.s), '60cqh', `${7 * pal.s}cqw`), fontWeight: 700, whiteSpace: 'nowrap', lineHeight: 1.4, borderRadius: '16px', bgcolor: pal.plate, px: pal.plate && 3 }}>
        已抽出 <Box component="span" sx={{ color: pal.title }}>{done}</Box> / {total} 項
      </Typography>
    </Fit>
  );
}

/** 一整排倒三角彩旗，四個顏色輪流 */
function Bunting() {
  const { flags } = usePal();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="40">${flags.map((c, i) => `<path d="M${i * 60 + 2} 0h56l-28 40z" fill="${c}"/>`).join('')}</svg>`;
  // 縮放後最下面一排像素會混到上緣的顏色，看起來像一條線，切掉
  return <Box aria-hidden sx={{ height: '100%', clipPath: 'inset(0 0 2px)', backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`, backgroundRepeat: 'repeat-x', backgroundSize: 'auto 100%' }} />;
}

/** 跑馬燈：文字從右往左跑，長度越長跑越久，速度固定 */
function Ticker({ text }: { text: string }) {
  const pal = usePal();
  const run = keyframes`from { transform: translateX(0) } to { transform: translateX(-100%) }`;
  return (
    <Box sx={{ height: '100%', bgcolor: pal.primary, color: pal.heroText, overflow: 'hidden', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center' }}>
      <Box component="span" sx={{
        flexShrink: 0, pl: '100cqw', fontSize: `min(${f(120, pal.s)}px, ${50 * pal.s}cqh)`, fontWeight: 900,
        animation: `${run} ${Math.max(12, text.length * 0.45 + 10)}s linear infinite`,
      }}>{text}</Box>
    </Box>
  );
}

/** 白底卡片外框，公告、倒數、時鐘、QR Code、統計共用；fit=false 時內容自己處理放不下的情況 */
function Card({ children, fit = true }: { children: ReactNode; fit?: boolean }) {
  const pal = usePal();
  return (
    <Box sx={{
      height: '100%', boxSizing: 'border-box', borderRadius: '24px', bgcolor: '#fff', border: `3px solid ${pal.accent}`, color: pal.cardInk,
      p: '4cqh 4cqw', overflow: 'hidden', animation: `${fade} .5s ease-out`,
    }}>
      {fit ? <Fit gap="2cqh">{children}</Fit> : children}
    </Box>
  );
}

function GiftIcon() {
  const pal = usePal();
  return (
    <Box component="svg" viewBox="0 0 64 64" aria-hidden sx={{ width: 'min(110px, 13cqh)', height: 'min(110px, 13cqh)' }}>
      <rect x="9" y="27" width="46" height="31" rx="3" fill={pal.giftBox} />
      <rect x="6" y="19" width="52" height="10" rx="3" fill={pal.giftBox} />
      <rect x="28" y="19" width="8" height="39" fill={pal.pill} />
      <path d="M32 19c-4-9-15-11-15-4 0 4 7 5 15 4zM32 19c4-9 15-11 15-4 0 4-7 5-15 4z" fill={pal.pill} />
    </Box>
  );
}

export function Hero({ claim, multi, showDept }: { claim: Winner | null; multi: boolean; showDept: boolean }) {
  const pal = usePal();
  const { s } = pal;
  const stacked = useStacked();
  const lines = claim ? prizeLines(claim) : [];
  return (
    <Box key={claim ? `${claim.key}:${claim.winnerName}` : 'empty'} sx={{
      height: '100%', boxSizing: 'border-box', borderRadius: '32px', bgcolor: pal.primary, border: `4px solid ${pal.primary}`, boxShadow: 'inset 0 0 0 6px #fff', color: pal.heroText,
      px: 4, py: 'min(40px, 4cqh)', overflow: 'hidden', animation: claim ? `${pop} .7s ease-out` : undefined,
    }}>
      <Fit gap="min(16px, 2cqh)">
        <Box sx={{ flexShrink: 0, lineHeight: 0 }}><GiftIcon /></Box>
        {!claim && <Typography sx={{ fontSize: fs(f(40, s), '9cqh', '7cqw'), fontWeight: 900 }}>等待抽出<br />第一位得獎者</Typography>}
        {claim && (
          <>
            <Box sx={{ bgcolor: pal.pill, color: pal.pillText, fontSize: fs(f(22, s), '5cqh'), fontWeight: 900, px: 3, py: 0.75, borderRadius: 999 }}>
              {multi ? `${claim.stationName}｜` : ''}恭喜得獎
            </Box>
            <Typography sx={{ fontSize: fs(f(34, s), '6cqh', '6cqw'), fontWeight: 900, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
              {lines.slice(0, -1).join(' ')}
              <Box component="span" sx={{ display: 'block', color: pal.heroAccent }}>{lines.at(-1)}</Box>
            </Typography>
            <Typography sx={{ fontSize: fs(f(stacked ? 72 : 108, s), '16cqh', '18cqw'), fontWeight: 900, lineHeight: 1.1, overflowWrap: 'anywhere' }}>
              {claim.winnerName}
            </Typography>
            {showDept && <Typography sx={{ fontSize: fs(f(30, s), '6cqh', '6cqw'), fontWeight: 700, color: pal.heroSub }}>{claim.winnerDept ?? ''}</Typography>}
          </>
        )}
      </Fit>
    </Box>
  );
}

function PrizeList({ d, hold }: { d: WidgetData; hold: number | null }) {
  const pal = usePal();
  // 已得獎的排前面（最新的在最上面），還沒抽出的照獎號排在後面
  const list = [...d.winners, ...d.all.filter(x => x.winnerName === null)];
  if (d.all.length === 0) return <Fit gap="0px"><Typography sx={{ fontSize: fs(28, '12cqh', '8cqw'), fontWeight: 700, color: pal.ink, borderRadius: '16px', bgcolor: pal.plate, px: 3, py: 1 }}>還沒有設定獎項</Typography></Fit>;
  return (
    <AutoScroll top={d.latest ? `${d.latest.key}:${d.latest.winnerName}` : ''} hold={hold}>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 440px), 1fr))', gap: 1.5 }}>
        {list.map(x => <PrizeCard key={x.key} claim={x} multi={d.multi} showDept={d.showDept} showPending={d.showPending} fresh={x.key === d.latest?.key} />)}
      </Box>
    </AutoScroll>
  );
}

function PrizeCard({ claim, multi, showDept, showPending, fresh }: { claim: Claim; multi: boolean; showDept: boolean; showPending: boolean; fresh: boolean }) {
  const pal = usePal();
  const { s } = pal;
  const lines = prizeLines(claim);
  return (
    <Box sx={{
      display: 'flex', alignItems: 'center', gap: 2, py: 1.5, px: 2, borderRadius: '18px', bgcolor: '#fff', border: `2px solid ${pal.accent}`,
      animation: fresh ? `${pal.glow} 1.6s ease-in-out 3` : undefined,
    }}>
      <Box sx={{ flexShrink: 0, minWidth: f(76, s), height: f(52, s), px: 1, borderRadius: '12px', bgcolor: pal.accent, color: pal.badgeText, fontSize: f(24, s), fontWeight: 900, display: 'grid', placeItems: 'center' }}>
        {lines.at(-1)}
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography sx={{ fontSize: f(18, s), fontWeight: 700, color: pal.cardInk, overflowWrap: 'anywhere', lineHeight: 1.35 }}>
          {multi && `${claim.stationName}｜`}{lines.slice(0, -1).join(' ')}
        </Typography>
        <Typography sx={{ fontSize: f(22, s), fontWeight: 900, color: pal.winner, lineHeight: 1.4, overflowWrap: 'anywhere' }}>
          {/* 名字或部門太長時換行，部門整個移到下一行，不切成刪節號 */}
          {claim.winnerName !== null
            ? <><Box component="span" sx={{ mr: 1.5 }}>{claim.winnerName}</Box>{showDept && <Box component="span" sx={{ display: 'inline-block', fontSize: f(18, s), fontWeight: 700 }}>{claim.winnerDept ?? ''}</Box>}</>
            : '—'}
        </Typography>
      </Box>
      {showPending && claim.winnerName !== null && claim.at === null && (
        <Box sx={{ flexShrink: 0, bgcolor: pal.pill, color: pal.pillText, fontSize: f(18, s), fontWeight: 900, px: 1.5, py: 0.5, borderRadius: 999 }}>待領獎</Box>
      )}
    </Box>
  );
}

/** 內容比區塊長時自動慢慢往下捲，到底停一下再回到最上面；有新得獎者時（top 改變）回到最上面停久一點 */
function AutoScroll({ top, hold, children }: { top: string; hold: number | null; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = 0;
    // 開始捲之前停 10 秒；跟別的元件輪流顯示時只停五分之一的時間，不然還沒捲就換下一個了
    let wait = hold === null ? 250 : Math.min(250, hold * 5);
    const t = setInterval(() => {
      if (el.scrollHeight <= el.clientHeight + 4) return;
      if (wait > 0) { wait--; return; }
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
        el.scrollTop = 0;
        wait = 80;
        return;
      }
      el.scrollTop += 1;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) wait = 80;
    }, 40);
    return () => clearInterval(t);
  }, [top, hold]);
  const mask = 'linear-gradient(transparent, #000 16px, #000 calc(100% - 24px), transparent)';
  return <Box ref={ref} sx={{ height: '100%', overflow: 'hidden', py: 1, boxSizing: 'border-box', maskImage: mask, WebkitMaskImage: mask }}>{children}</Box>;
}

function Stats({ stations, hold }: { stations: BoardStation[]; hold: number | null }) {
  const pal = usePal();
  const { s } = pal;
  const rows = stations.map(st => ({ id: st.id, name: st.name, done: st.prizes.filter(p => p.winnerName !== null).length, total: st.prizes.length }));
  const done = rows.reduce((n, r) => n + r.done, 0);
  const total = rows.reduce((n, r) => n + r.total, 0);
  return (
    <Card fit={false}>
      <AutoScroll top="" hold={hold}>
        <Box sx={{ minHeight: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 'min(20px, 3cqh)' }}>
          <Typography sx={{ fontSize: fs(f(28, s), '9cqh', '6cqw'), fontWeight: 900, color: pal.cardInk }}>
            獎項進度　<Box component="span" sx={{ color: pal.primary }}>{done}</Box> / {total}
          </Typography>
          {rows.map(r => (
            <Box key={r.id} sx={{ fontSize: fs(f(22, s), '7cqh', '4.5cqw'), fontWeight: 700 }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
                <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</Box>
                <Box sx={{ flexShrink: 0 }}>已抽出 {r.done} / {r.total}，剩 {r.total - r.done}</Box>
              </Box>
              <Box sx={{ mt: 0.5, height: 'min(14px, 3cqh)', borderRadius: 999, bgcolor: `${pal.accent}33`, overflow: 'hidden' }}>
                <Box sx={{ height: '100%', width: `${r.total ? (r.done / r.total) * 100 : 0}%`, bgcolor: pal.accent, transition: 'width .6s' }} />
              </Box>
            </Box>
          ))}
          {rows.length === 0 && <Typography sx={{ fontSize: fs(22, '7cqh', '4.5cqw'), opacity: 0.6 }}>還沒有設定獎項</Typography>}
        </Box>
      </AutoScroll>
    </Card>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');

function Clock() {
  const pal = usePal();
  const now = new Date(useNow(1000));
  const date = now.toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'long' });
  return (
    <Card>
      <Typography sx={{ fontSize: fs(48, '12cqh', '8cqw'), fontWeight: 700 }}>{date}</Typography>
      <Typography sx={{ fontSize: fs(200, '40cqh', '22cqw'), fontWeight: 900, lineHeight: 1, color: pal.primary, fontVariantNumeric: 'tabular-nums' }}>
        {pad(now.getHours())}:{pad(now.getMinutes())}
      </Typography>
    </Card>
  );
}

function Countdown({ label, at, done }: { label: string; at: number; done: string }) {
  const pal = usePal();
  const left = Math.max(0, Math.ceil((at - useNow(500)) / 1000));
  const d = Math.floor(left / 86400);
  const time = `${d ? `${d} 天 ` : ''}${pad(Math.floor(left / 3600) % 24)}:${pad(Math.floor(left / 60) % 60)}:${pad(left % 60)}`;
  return (
    <Card>
      {label && <Typography sx={{ fontSize: fs(56, '12cqh', '8cqw'), fontWeight: 900, overflowWrap: 'anywhere' }}>{label}</Typography>}
      <Typography sx={{
        fontSize: left ? fs(180, '34cqh', '15cqw') : fs(140, '30cqh', '14cqw'), fontWeight: 900, lineHeight: 1.05, color: pal.primary, fontVariantNumeric: 'tabular-nums',
        ...(left ? { whiteSpace: 'nowrap' } : { overflowWrap: 'anywhere' }),
      }}>
        {left ? time : done || '時間到！'}
      </Typography>
    </Card>
  );
}

function Notice({ title, text }: { title: string; text: string }) {
  const pal = usePal();
  const { s } = pal;
  return (
    <Card>
      {title && <Typography sx={{ fontSize: fs(f(72, s), '18cqh', '10cqw'), fontWeight: 900, color: pal.primary, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{title}</Typography>}
      {text && <Typography sx={{ fontSize: fs(f(40, s), '9cqh', '6cqw'), fontWeight: 700, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</Typography>}
    </Card>
  );
}

function Qr({ url, caption }: { url: string; caption: string }) {
  const { data, size } = encode(url, { border: 2 });
  const path = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <Card>
      <Box component="svg" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label={caption || 'QR Code'}
        sx={{ width: 'min(70cqh, 80cqw)', height: 'min(70cqh, 80cqw)', flexShrink: 0 }}>
        <rect width={size} height={size} fill="#fff" />
        <path d={path} fill="#000" />
      </Box>
      {caption && <Typography sx={{ fontSize: fs(44, '10cqh', '7cqw'), fontWeight: 900, whiteSpace: 'nowrap' }}>{caption}</Typography>}
    </Card>
  );
}

function Images({ ids, seconds, url }: { ids: string[]; seconds: number; url: (id: string) => string }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    setI(0);
    if (ids.length < 2) return;
    const t = setInterval(() => setI(n => (n + 1) % ids.length), seconds * 1000);
    return () => clearInterval(t);
  }, [ids.join(','), seconds]);
  const id = ids[i % ids.length];
  if (!id) return null;
  return (
    <Box sx={{ height: '100%', position: 'relative', borderRadius: '24px', overflow: 'hidden', bgcolor: '#fff' }}>
      <Box key={id} component="img" src={url(id)} alt="" sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', animation: `${fade} .8s ease-out` }} />
      {/* 下一張先載好，換圖時不會閃白 */}
      {ids.length > 1 && <Box component="img" src={url(ids[(i + 1) % ids.length]!)} alt="" sx={{ display: 'none' }} />}
    </Box>
  );
}
