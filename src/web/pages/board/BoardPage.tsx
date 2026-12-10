import FullscreenIcon from '@mui/icons-material/Fullscreen';
import { Box, Button, Chip, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { BOARD_POLL_MS, BOARD_PRESETS, DEFAULT_BOARD_THEME, contrast, readable, type BoardData, type BoardPrize, type BoardTheme } from '../../../shared/board';
import { prizeLines } from '../../../shared/checkin';

// 電視用的得獎看板：不用登入，每 3 秒檢查一次，資料有變才重新下載；有新得獎者時放大顯示
// 外觀由承辦人在「得獎看板 → 外觀設定」調整，文字色會依底色自動換成看得清楚的顏色；全部純色不用漸層
const pop = keyframes`0% { transform: scale(.9); opacity: 0 } 60% { transform: scale(1.02); opacity: 1 } 100% { transform: scale(1) }`;

type Claim = BoardPrize & { stationName: string; key: string };

/** 兩個顏色依比例混合，w 是 b 的比例 */
const mix = (a: string, b: string, w: number) =>
  `#${[1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - w) + parseInt(b.slice(i, i + 2), 16) * w).toString(16).padStart(2, '0')).join('')}`;

/** 由外觀設定算出畫面上每個地方用的顏色與字級倍率 */
function palette(t: BoardTheme) {
  const p = BOARD_PRESETS[t.preset];
  const heroText = readable('#FFFFFF', t.primary);
  return {
    s: t.scale === 'large' ? 1.2 : 1,
    bg: t.bg,
    ink: readable(p.ink, t.bg),
    title: readable(t.primary, t.bg, 3),
    primary: t.primary,
    heroText,
    // 獎號與部門用淡化的亮色點綴；跟大字報底色太接近時改用一般文字色
    heroAccent: readable(mix(p.highlight, '#FFFFFF', 0.4), t.primary, 3, heroText),
    heroSub: readable(mix(p.highlight, '#FFFFFF', 0.55), t.primary, 3, heroText),
    pill: p.highlight,
    pillText: readable(p.ink, p.highlight),
    giftBox: contrast(t.bg, t.primary) >= 2 ? t.bg : heroText,
    cardInk: p.ink,
    accent: t.accent,
    badgeText: readable('#FFFFFF', t.accent, 3),
    // 得獎人姓名用清單色再壓深一點
    winner: readable(mix(t.accent, p.ink, 0.25), '#FFFFFF', 3, p.ink),
    flags: p.flags,
    glow: keyframes`0%, 100% { box-shadow: 0 0 0 0 ${t.primary}00 } 50% { box-shadow: 0 0 0 6px ${t.primary}59 }`,
  };
}
type Palette = ReturnType<typeof palette>;
const Pal = createContext<Palette>(palette(DEFAULT_BOARD_THEME));
const usePal = () => useContext(Pal);
const f = (px: number, s: number) => Math.round(px * s);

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

  const title = data ? data.theme.title || data.event.name : '';
  useEffect(() => {
    const prev = document.title;
    document.title = title ? `${title}｜得獎看板` : '得獎看板';
    return () => { document.title = prev; };
  }, [title]);

  if (data) return <BoardView data={data} offline={offline} />;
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

/** 看板畫面本體；外觀設定的預覽也用這個（preview 時不藏滑鼠、不顯示全螢幕按鈕） */
export function BoardView({ data, offline = false, preview = false }: { data: BoardData; offline?: boolean; preview?: boolean }) {
  const t = data.theme;
  const pal = palette(t);
  const { s } = pal;
  const all: Claim[] = data.stations.flatMap(st => st.prizes.map(p => ({ ...p, stationName: st.name, key: `${st.id}:${p.no}` })));
  // 已得獎的排前面（最新的在最上面），還沒抽出的照獎號排在後面
  const claims = all.filter(x => x.at !== null).sort((a, b) => b.at! - a.at!);
  const list = [...claims, ...all.filter(x => x.at === null)];
  const latest = claims[0] ?? null;
  const multi = data.stations.length > 1;
  const showList = t.layout !== 'hero';
  const showHero = t.layout !== 'list';

  return (
    <Pal.Provider value={pal}>
      <Screen bunting={t.bunting} preview={preview}>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 2, px: { xs: 2, md: 4 }, pt: 2, pb: 2 }}>
          {t.logo && <Box component="img" src={t.logo} alt="" sx={{ height: f(64, s), maxWidth: 280, objectFit: 'contain', flexShrink: 0 }} />}
          <Box sx={{ flex: { xs: '1 1 100%', md: 1 }, minWidth: 0 }}>
            <Typography sx={{
              fontSize: f(38, s), fontWeight: 900, color: pal.title, lineHeight: 1.25,
              whiteSpace: { md: 'nowrap' }, overflow: { md: 'hidden' }, textOverflow: { md: 'ellipsis' },
            }}>{t.title || data.event.name}</Typography>
            {t.subtitle && <Typography sx={{ fontSize: f(22, s), fontWeight: 700, color: pal.ink, opacity: 0.85, lineHeight: 1.4 }}>{t.subtitle}</Typography>}
          </Box>
          {data.rehearsal && <Chip label="演練" sx={{ bgcolor: pal.pill, color: pal.pillText, fontWeight: 900, fontSize: 22, height: 44, px: 1 }} />}
          {offline && <Chip label="連線中斷，重試中" sx={{ bgcolor: pal.primary, color: pal.heroText, fontWeight: 700, fontSize: 18, height: 40 }} />}
          <Typography sx={{ fontSize: f(24, s), fontWeight: 700, whiteSpace: 'nowrap' }}>
            已抽出 <Box component="span" sx={{ color: pal.title }}>{claims.length}</Box> / {all.length} 項
          </Typography>
          {!preview && <FullscreenButton />}
        </Box>

        <Box sx={{
          flex: { xs: '0 0 auto', md: '1 1 0' }, minHeight: 0, display: 'grid', gap: 3, px: { xs: 2, md: 4 }, pb: 3,
          gridTemplateColumns: { xs: '1fr', md: showHero && showList ? 'minmax(0, 2fr) minmax(0, 3fr)' : '1fr' },
        }}>
          {showHero && <Hero claim={latest} multi={multi} showDept={t.showDept} />}
          {showList && (
            <AutoScroll top={latest ? `${latest.key}:${latest.at}` : ''}>
              {all.length === 0
                ? <Typography sx={{ fontSize: 28, fontWeight: 700, opacity: 0.6, textAlign: 'center', mt: 8 }}>還沒有設定獎項</Typography>
                : (
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: `repeat(${showHero ? 2 : 3}, minmax(0, 1fr))` }, gap: 1.5 }}>
                    {list.map(x => <PrizeCard key={x.key} claim={x} multi={multi} showDept={t.showDept} fresh={x.key === latest?.key} />)}
                  </Box>
                )}
            </AutoScroll>
          )}
        </Box>
      </Screen>
    </Pal.Provider>
  );
}

function Screen({ children, bunting, preview = false }: { children: ReactNode; bunting: boolean; preview?: boolean }) {
  const pal = usePal();
  return (
    <Box sx={{
      position: 'fixed', inset: 0, bgcolor: pal.bg, color: pal.ink, display: 'flex', flexDirection: 'column', cursor: preview ? 'default' : 'none',
      overflowX: 'hidden', overflowY: { xs: 'auto', md: 'hidden' },
    }}>
      {bunting && <Bunting />}
      {children}
    </Box>
  );
}

/** 頂端一整排倒三角彩旗，四個顏色輪流 */
function Bunting() {
  const { flags } = usePal();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="40">${flags.map((c, i) => `<path d="M${i * 60 + 2} 0h56l-28 40z" fill="${c}"/>`).join('')}</svg>`;
  return <Box aria-hidden sx={{ flexShrink: 0, height: 40, backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`, backgroundRepeat: 'repeat-x' }} />;
}

function GiftIcon() {
  const pal = usePal();
  return (
    <svg width="110" height="110" viewBox="0 0 64 64" aria-hidden>
      <rect x="9" y="27" width="46" height="31" rx="3" fill={pal.giftBox} />
      <rect x="6" y="19" width="52" height="10" rx="3" fill={pal.giftBox} />
      <rect x="28" y="19" width="8" height="39" fill={pal.pill} />
      <path d="M32 19c-4-9-15-11-15-4 0 4 7 5 15 4zM32 19c4-9 15-11 15-4 0 4-7 5-15 4z" fill={pal.pill} />
    </svg>
  );
}

function Hero({ claim, multi, showDept }: { claim: Claim | null; multi: boolean; showDept: boolean }) {
  const pal = usePal();
  const { s } = pal;
  const lines = claim ? prizeLines(claim) : [];
  return (
    <Box key={claim ? `${claim.key}:${claim.at}` : 'empty'} sx={{
      borderRadius: '32px', bgcolor: pal.primary, border: `4px solid ${pal.primary}`, boxShadow: 'inset 0 0 0 6px #fff', color: pal.heroText,
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 2,
      px: 4, py: 5, minHeight: 0, overflow: 'hidden', animation: claim ? `${pop} .7s ease-out` : undefined,
    }}>
      <Box sx={{ flexShrink: 0, lineHeight: 0 }}><GiftIcon /></Box>
      {!claim && <Typography sx={{ fontSize: f(40, s), fontWeight: 900 }}>等待抽出<br />第一位得獎者</Typography>}
      {claim && (
        <>
          <Box sx={{ bgcolor: pal.pill, color: pal.pillText, fontSize: f(22, s), fontWeight: 900, px: 3, py: 0.75, borderRadius: 999 }}>
            {multi ? `${claim.stationName}｜` : ''}恭喜得獎
          </Box>
          <Typography sx={{ fontSize: f(34, s), fontWeight: 900, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
            {lines.slice(0, -1).join(' ')}
            <Box component="span" sx={{ display: 'block', color: pal.heroAccent }}>{lines.at(-1)}</Box>
          </Typography>
          <Typography sx={{ fontSize: { xs: f(72, s), md: f(108, s) }, fontWeight: 900, lineHeight: 1.1, overflowWrap: 'anywhere' }}>{claim.winnerName ?? ''}</Typography>
          {showDept && <Typography sx={{ fontSize: f(30, s), fontWeight: 700, color: pal.heroSub }}>{claim.winnerDept ?? ''}</Typography>}
        </>
      )}
    </Box>
  );
}

function PrizeCard({ claim, multi, showDept, fresh }: { claim: Claim; multi: boolean; showDept: boolean; fresh: boolean }) {
  const pal = usePal();
  const { s } = pal;
  const lines = prizeLines(claim);
  const won = claim.at !== null;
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
        <Typography sx={{ fontSize: f(22, s), fontWeight: 900, color: pal.winner, lineHeight: 1.4 }} noWrap>
          {won
            ? <>{claim.winnerName ?? ''}{showDept && <Box component="span" sx={{ fontSize: f(18, s), fontWeight: 700, ml: 1.5 }}>{claim.winnerDept ?? ''}</Box>}</>
            : '—'}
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
