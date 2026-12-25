import { useState } from 'react';

interface State<T> { past: T[]; now: T; future: T[]; tag: string | undefined; at: number }

/** 最多記住幾步 */
const MAX = 100;
/** 同一個 tag 在這段時間內的連續修改算同一步，打字時不會一個字一步 */
const JOIN_MS = 1000;

/** 可以復原與重做的狀態 */
export function useHistory<T>(initial: T) {
  const [s, setS] = useState<State<T>>({ past: [], now: initial, future: [], tag: undefined, at: 0 });
  return {
    now: s.now,
    canUndo: s.past.length > 0,
    canRedo: s.future.length > 0,
    set: (f: (v: T) => T, tag?: string) => {
      const at = Date.now();
      setS(x => {
        const join = tag !== undefined && tag === x.tag && at - x.at < JOIN_MS && x.past.length > 0;
        return { past: join ? x.past : [...x.past, x.now].slice(-MAX), now: f(x.now), future: [], tag, at };
      });
    },
    /** 改掉整份紀錄，不算一步；用在無法復原的事（圖片已經從伺服器刪掉） */
    setAll: (f: (v: T) => T) => setS(x => ({ ...x, past: x.past.map(f), now: f(x.now), future: x.future.map(f) })),
    undo: () => setS(x => (x.past.length ? { past: x.past.slice(0, -1), now: x.past.at(-1)!, future: [x.now, ...x.future], tag: undefined, at: 0 } : x)),
    redo: () => setS(x => (x.future.length ? { past: [...x.past, x.now], now: x.future[0]!, future: x.future.slice(1), tag: undefined, at: 0 } : x)),
  };
}
