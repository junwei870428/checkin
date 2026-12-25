import { useEffect, useReducer } from 'react';

const TICK_MS = 30_000;

/** 定時重畫，讓跟目前時間有關的提示自己出現或消失 */
export function useTick() {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const t = setInterval(tick, TICK_MS);
    return () => clearInterval(t);
  }, []);
}
