import { useEffect } from 'react';

/** 瀏覽器在連線閒置滿 10 秒後才會主動檢查它是否還活著，所以要比 10 秒長一點 */
const KEEP_ALIVE_MS = 12_000;
const KEEP_ALIVE_TIMEOUT_MS = 10_000;

/**
 * 定期跟伺服器打招呼：連線無聲斷掉時在背景先換好新的，不要等到有人刷卡才發現。
 * 抓的是靜態檔，不會動到 Worker 與資料庫；失敗不用處理，目的只是讓瀏覽器檢查連線。
 */
export function useKeepAlive(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      fetch('/manifest.webmanifest', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(KEEP_ALIVE_TIMEOUT_MS) }).catch(() => {});
    }, KEEP_ALIVE_MS);
    return () => clearInterval(t);
  }, [active]);
}
