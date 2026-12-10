import FullscreenIcon from '@mui/icons-material/Fullscreen';
import { Box, Button, Chip, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { BOARD_POLL_MS, type BoardData, type BoardPrize } from '../../../shared/board';
import { prizeLines } from '../../../shared/checkin';

// 電視用的得獎看板：不用登入，每 3 秒檢查一次，資料有變才重新下載；有新得獎者時放大顯示
// 配色：聖誕童趣糖果色，清單用怡利形象色；全部純色不用漸層
const C = {
  bg: '#FFF4E3',
  ink: '#4A2318',
  red: '#C8102E',
  yellow: '#F6C445',
  brand: '#319DA7',
  brandInk: '#3F7F86',
  goldLight: '#FFE08A',
  goldPale: '#FFE9A8',
};
const FLAGS = ['#D7263D', '#F6C445', '#1F7A4D', '#F28FA8'];
const pop = keyframes`0% { transform: scale(.9); opacity: 0 } 60% { transform: scale(1.02); opacity: 1 } 100% { transform: scale(1) }`;
const glow = keyframes`0%, 100% { box-shadow: 0 0 0 0 rgba(200,16,46,0) } 50% { box-shadow: 0 0 0 6px rgba(200,16,46,.35) }`;

type Claim = BoardPrize & { stationName: string; key: string };

export default function BoardPage() {
  const { token = '' } = useParams();
  const [data, setData] = useState<BoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    let etag: string | null = null;
    const load = async () => {
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (etag) headers['If-None-Match'] = etag;
        const res = await fetch(`/api/board/${encodeURIComponent(token)}`, { headers, cache: 'no-store' });
        // 304：沒有新的得獎紀錄，沿用畫面上的資料
        const body = res.status === 304 ? null : await res.json().catch(() => null);
        if (stop) return;
        if (res.status === 404) {
          setError((body as { error?: { message?: string } } | null)?.error?.message ?? '看板連結無效');
          return;
        }
        if (res.status !== 304) {
          if (!res.ok) throw new Error(String(res.status));
          setData(body as BoardData);
          etag = res.headers.get('ETag');
        }
        setOffline(false);
      } catch {
        if (!stop) setOffline(true);
      }
      if (!stop) timer = setTimeout(load, BOARD_POLL_MS);
    };
    void load();
    return () => { stop = true; clearTimeout(timer); };
  }, [token]);

  useEffect(() => {
    const prev = document.title;
    document.title = data ? `${data.event.name}｜得獎看板` : '得獎看板';
    return () => { document.title = prev; };
  }, [data]);

  if (error) return <Screen><Typography sx={{ fontSize: 40, fontWeight: 900, color: C.red, m: 'auto', textAlign: 'center', px: 4 }}>{error}</Typography></Screen>;
  if (!data) return <Screen><Typography sx={{ fontSize: 32, fontWeight: 700, m: 'auto', opacity: 0.7 }}>載入中…</Typography></Screen>;

  const all: Claim[] = data.stations.flatMap(s => s.prizes.map(p => ({ ...p, stationName: s.name, key: `${s.id}:${p.no}` })));
  // 已得獎的排前面（最新的在最上面），還沒抽出的照獎號排在後面
  const claims = all.filter(x => x.at !== null).sort((a, b) => b.at! - a.at!);
  const list = [...claims, ...all.filter(x => x.at === null)];
  const latest = claims[0] ?? null;
  const multi = data.stations.length > 1;

  return (
    <Screen>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 2, px: { xs: 2, md: 4 }, pt: 2, pb: 2 }}>
        <Typography sx={{
          fontSize: 38, fontWeight: 900, color: C.red, flex: { xs: '1 1 100%', md: 1 }, minWidth: 0, lineHeight: 1.25,
          whiteSpace: { md: 'nowrap' }, overflow: { md: 'hidden' }, textOverflow: { md: 'ellipsis' },
        }}>{data.event.name}</Typography>
        {data.rehearsal && <Chip label="演練" sx={{ bgcolor: C.yellow, color: C.ink, fontWeight: 900, fontSize: 22, height: 44, px: 1 }} />}
        {offline && <Chip label="連線中斷，重試中" sx={{ bgcolor: C.red, color: '#fff', fontWeight: 700, fontSize: 18, height: 40 }} />}
        <Typography sx={{ fontSize: 24, fontWeight: 700, whiteSpace: 'nowrap' }}>
          已抽出 <Box component="span" sx={{ color: C.red }}>{claims.length}</Box> / {all.length} 項
        </Typography>
        <FullscreenButton />
      </Box>

      <Box sx={{
        flex: { xs: '0 0 auto', md: '1 1 0' }, minHeight: 0, display: 'grid', gap: 3, px: { xs: 2, md: 4 }, pb: 3,
        gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 2fr) minmax(0, 3fr)' },
      }}>
        <Hero claim={latest} multi={multi} />
        <AutoScroll top={latest ? `${latest.key}:${latest.at}` : ''}>
          {all.length === 0
            ? <Typography sx={{ fontSize: 28, fontWeight: 700, opacity: 0.6, textAlign: 'center', mt: 8 }}>還沒有設定獎項</Typography>
            : (
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
                {list.map(x => <PrizeCard key={x.key} claim={x} multi={multi} fresh={x.key === latest?.key} />)}
              </Box>
            )}
        </AutoScroll>
      </Box>
    </Screen>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return (
    <Box sx={{
      position: 'fixed', inset: 0, bgcolor: C.bg, color: C.ink, display: 'flex', flexDirection: 'column', cursor: 'none',
      overflowX: 'hidden', overflowY: { xs: 'auto', md: 'hidden' },
    }}>
      <Bunting />
      {children}
    </Box>
  );
}

/** 頂端一整排倒三角彩旗：紅、黃、綠、粉紅輪流 */
function Bunting() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="40">${FLAGS.map((c, i) => `<path d="M${i * 60 + 2} 0h56l-28 40z" fill="${c}"/>`).join('')}</svg>`;
  return <Box aria-hidden sx={{ flexShrink: 0, height: 40, backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`, backgroundRepeat: 'repeat-x' }} />;
}

function GiftIcon() {
  return (
    <svg width="110" height="110" viewBox="0 0 64 64" aria-hidden>
      <rect x="9" y="27" width="46" height="31" rx="3" fill={C.bg} />
      <rect x="6" y="19" width="52" height="10" rx="3" fill={C.bg} />
      <rect x="28" y="19" width="8" height="39" fill={C.yellow} />
      <path d="M32 19c-4-9-15-11-15-4 0 4 7 5 15 4zM32 19c4-9 15-11 15-4 0 4-7 5-15 4z" fill={C.yellow} />
    </svg>
  );
}

function Hero({ claim, multi }: { claim: Claim | null; multi: boolean }) {
  const lines = claim ? prizeLines(claim) : [];
  return (
    <Box key={claim ? `${claim.key}:${claim.at}` : 'empty'} sx={{
      borderRadius: '32px', bgcolor: C.red, border: `4px solid ${C.red}`, boxShadow: 'inset 0 0 0 6px #fff', color: '#fff',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 2,
      px: 4, py: 5, minHeight: 0, overflow: 'hidden', animation: claim ? `${pop} .7s ease-out` : undefined,
    }}>
      <Box sx={{ flexShrink: 0, lineHeight: 0 }}><GiftIcon /></Box>
      {!claim && <Typography sx={{ fontSize: 40, fontWeight: 900 }}>等待抽出<br />第一位得獎者</Typography>}
      {claim && (
        <>
          <Box sx={{ bgcolor: C.yellow, color: C.ink, fontSize: 22, fontWeight: 900, px: 3, py: 0.75, borderRadius: 999 }}>
            {multi ? `${claim.stationName}｜` : ''}恭喜得獎
          </Box>
          <Typography sx={{ fontSize: 34, fontWeight: 900, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
            {lines.slice(0, -1).join(' ')}
            <Box component="span" sx={{ display: 'block', color: C.goldLight }}>{lines.at(-1)}</Box>
          </Typography>
          <Typography sx={{ fontSize: { xs: 72, md: 108 }, fontWeight: 900, lineHeight: 1.1, overflowWrap: 'anywhere' }}>{claim.winnerName ?? ''}</Typography>
          <Typography sx={{ fontSize: 30, fontWeight: 700, color: C.goldPale }}>{claim.winnerDept ?? ''}</Typography>
        </>
      )}
    </Box>
  );
}

function PrizeCard({ claim, multi, fresh }: { claim: Claim; multi: boolean; fresh: boolean }) {
  const lines = prizeLines(claim);
  const won = claim.at !== null;
  return (
    <Box sx={{
      display: 'flex', alignItems: 'center', gap: 2, py: 1.5, px: 2, borderRadius: '18px', bgcolor: '#fff', border: `2px solid ${C.brand}`,
      animation: fresh ? `${glow} 1.6s ease-in-out 3` : undefined,
    }}>
      <Box sx={{ flexShrink: 0, minWidth: 76, height: 52, px: 1, borderRadius: '12px', bgcolor: C.brand, color: '#fff', fontSize: 24, fontWeight: 900, display: 'grid', placeItems: 'center' }}>
        {lines.at(-1)}
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography sx={{ fontSize: 18, fontWeight: 700, color: C.ink, overflowWrap: 'anywhere', lineHeight: 1.35 }}>
          {multi && `${claim.stationName}｜`}{lines.slice(0, -1).join(' ')}
        </Typography>
        <Typography sx={{ fontSize: 22, fontWeight: 900, color: C.brandInk, lineHeight: 1.4 }} noWrap>
          {won ? <>{claim.winnerName ?? ''}<Box component="span" sx={{ fontSize: 18, fontWeight: 700, ml: 1.5 }}>{claim.winnerDept ?? ''}</Box></> : '—'}
        </Typography>
      </Box>
    </Box>
  );
}

/** 清單比畫面長時自動慢慢往下捲，到底停一下再回到最上面；有新得獎者時（top 改變）回到最上面停久一點 */
function AutoScroll({ top, children }: { top: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = 0;
    let wait = 250;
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
  }, [top]);
  const fade = 'linear-gradient(transparent, #000 16px, #000 calc(100% - 24px), transparent)';
  return <Box ref={ref} sx={{ minHeight: 0, overflow: { xs: 'visible', md: 'hidden' }, py: 1, maskImage: { md: fade }, WebkitMaskImage: { md: fade } }}>{children}</Box>;
}

function FullscreenButton() {
  const [full, setFull] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  if (full || !document.documentElement.requestFullscreen) return null;
  return (
    <Button variant="outlined" startIcon={<FullscreenIcon />} onClick={() => void document.documentElement.requestFullscreen().catch(() => {})}
      sx={{ minHeight: 44, px: 2, color: C.ink, bgcolor: '#fff', border: `2px solid ${C.ink}`, borderRadius: '10px', fontWeight: 700, fontSize: 18, cursor: 'pointer', '&:hover': { bgcolor: '#fff', border: `2px solid ${C.ink}` } }}>
      全螢幕
    </Button>
  );
}
