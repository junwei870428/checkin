import FullscreenIcon from '@mui/icons-material/Fullscreen';
import { Box, Button, Chip, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { BOARD_POLL_MS, type BoardData, type BoardPrize } from '../../../shared/board';
import { prizeLines } from '../../../shared/checkin';

// 電視用的得獎看板：不用登入，每 3 秒檢查一次，資料有變才重新下載；有新得獎者時放大顯示
const BG = '#0B1220';
const GOLD = '#F5C542';
const pop = keyframes`0% { transform: scale(.6); opacity: 0 } 60% { transform: scale(1.06); opacity: 1 } 100% { transform: scale(1) }`;
const glow = keyframes`0%, 100% { box-shadow: 0 0 0 0 rgba(245,197,66,0) } 50% { box-shadow: 0 0 0 6px rgba(245,197,66,.55) }`;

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

  if (error) return <Screen><Typography sx={{ fontSize: 40, m: 'auto', textAlign: 'center', px: 4 }}>{error}</Typography></Screen>;
  if (!data) return <Screen><Typography sx={{ fontSize: 32, m: 'auto', opacity: 0.7 }}>載入中…</Typography></Screen>;

  const claims: Claim[] = data.stations.flatMap(s => s.prizes.filter(p => p.at !== null).map(p => ({ ...p, stationName: s.name, key: `${s.id}:${p.no}` })));
  const latest = claims.reduce<Claim | null>((m, x) => (!m || x.at! > m.at! ? x : m), null);
  const total = data.stations.reduce((n, s) => n + s.prizes.length, 0);
  const multi = data.stations.length > 1;

  return (
    <Screen>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, px: 4, pt: 2.5, pb: 1.5 }}>
        <Typography sx={{ fontSize: 34, fontWeight: 800, flex: 1, minWidth: 0 }} noWrap>{data.event.name}</Typography>
        {data.rehearsal && <Chip label="演練" sx={{ bgcolor: '#F2A900', color: '#1F1600', fontWeight: 800, fontSize: 22, height: 40 }} />}
        <Typography sx={{ fontSize: 26, opacity: 0.85 }}>已抽出 <b>{claims.length}</b> / {total} 項</Typography>
        {offline && <Chip label="連線中斷，重試中" sx={{ bgcolor: '#C62828', color: '#fff', fontWeight: 700 }} />}
        <FullscreenButton />
      </Box>

      <Hero claim={latest} multi={multi} />

      <AutoScroll>
        {data.stations.map(s => (
          <Box key={s.id} sx={{ mb: 3 }}>
            {multi && <Typography sx={{ fontSize: 26, fontWeight: 800, color: GOLD, mb: 1 }}>{s.name}</Typography>}
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 1.5 }}>
              {s.prizes.map(p => <PrizeCell key={p.no} prize={p} fresh={latest?.key === `${s.id}:${p.no}`} />)}
            </Box>
          </Box>
        ))}
        {total === 0 && <Typography sx={{ fontSize: 28, opacity: 0.7 }}>還沒有設定獎項</Typography>}
      </AutoScroll>
    </Screen>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return (
    <Box sx={{ position: 'fixed', inset: 0, bgcolor: BG, color: '#F8FAFC', display: 'flex', flexDirection: 'column', overflow: 'hidden', cursor: 'none' }}>
      {children}
    </Box>
  );
}

function Hero({ claim, multi }: { claim: Claim | null; multi: boolean }) {
  if (!claim) {
    return (
      <Box sx={{ mx: 4, my: 1, py: 5, borderRadius: 4, border: '2px dashed rgba(255,255,255,.25)', textAlign: 'center' }}>
        <Typography sx={{ fontSize: 44, fontWeight: 700, opacity: 0.75 }}>等待抽出第一位得獎者</Typography>
      </Box>
    );
  }
  const lines = prizeLines(claim);
  return (
    <Box key={`${claim.key}:${claim.at}`} sx={{
      mx: 4, my: 1, py: 3, px: 4, borderRadius: 4, textAlign: 'center', animation: `${pop} .7s ease-out`,
      background: 'linear-gradient(135deg, #7C2D12 0%, #B45309 45%, #CA8A04 100%)', boxShadow: '0 12px 40px rgba(0,0,0,.45)',
    }}>
      <Typography sx={{ fontSize: 26, fontWeight: 700, opacity: 0.9 }}>{multi ? `${claim.stationName}｜` : ''}恭喜得獎</Typography>
      <Typography sx={{ fontSize: { xs: 40, md: 64 }, fontWeight: 900, lineHeight: 1.15, mt: 1 }}>
        {lines.slice(0, -1).join(' ')} <Box component="span" sx={{ color: '#FEF3C7' }}>{lines.at(-1)}</Box>
      </Typography>
      <Typography sx={{ fontSize: { xs: 56, md: 96 }, fontWeight: 900, lineHeight: 1.1, mt: 1 }}>{claim.winnerName ?? ''}</Typography>
      <Typography sx={{ fontSize: { xs: 26, md: 36 }, fontWeight: 600, opacity: 0.95 }}>{claim.winnerDept ?? ''}</Typography>
    </Box>
  );
}

function PrizeCell({ prize, fresh }: { prize: BoardPrize; fresh: boolean }) {
  const won = prize.at !== null;
  return (
    <Box sx={{
      p: 1.5, borderRadius: 2, minHeight: 92,
      bgcolor: won ? 'rgba(245,197,66,.14)' : 'rgba(255,255,255,.05)',
      border: `1px solid ${won ? 'rgba(245,197,66,.6)' : 'rgba(255,255,255,.1)'}`,
      animation: fresh ? `${glow} 1.6s ease-in-out 3` : undefined,
    }}>
      <Typography sx={{ fontSize: 20, fontWeight: 700, opacity: won ? 1 : 0.75, overflowWrap: 'anywhere' }}>
        <Box component="span" sx={{ color: GOLD, mr: 1 }}>{`(${String(prize.no).padStart(2, '0')})`}</Box>{prize.name}
      </Typography>
      <Typography sx={{ fontSize: 24, fontWeight: 800, mt: 0.5, color: won ? '#FFFFFF' : 'rgba(255,255,255,.35)' }} noWrap>
        {won ? `${prize.winnerName ?? ''}｜${prize.winnerDept ?? ''}` : '—'}
      </Typography>
    </Box>
  );
}

/** 清單比畫面長時自動慢慢往下捲，到底停一下再回到最上面 */
function AutoScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let wait = 80;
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
  }, []);
  const fade = 'linear-gradient(transparent, #000 24px, #000 calc(100% - 24px), transparent)';
  return <Box ref={ref} sx={{ flex: 1, minHeight: 0, overflow: 'hidden', px: 4, pt: 2, pb: 2, maskImage: fade, WebkitMaskImage: fade }}>{children}</Box>;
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
      sx={{ color: '#fff', borderColor: 'rgba(255,255,255,.5)', cursor: 'pointer' }}>
      全螢幕
    </Button>
  );
}
