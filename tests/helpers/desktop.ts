import { inject } from 'vitest';

declare module 'vitest' {
  interface ProvidedContext {
    /** 只有 npm run test:desktop 才有：Rust 程式的網址，與放測試資料庫的資料夾 */
    desktop: { url: string; dir: string };
  }
}

export const desktop = inject('desktop') as { url: string; dir: string } | undefined;

/** 已經移植到 Rust 的 API。不在這裡的照舊打 Worker，兩邊讀寫同一個資料庫 */
const PORTED: Array<[method: string, path: RegExp]> = [
  ['GET', /^\/api\/events\/[^/?]+$/],
];

export const isPorted = (method: string, path: string) => PORTED.some(([m, re]) => m === method && re.test(path));

/** 單機版不適用的案例，用完整的測試名稱對應 */
export const NOT_IN_DESKTOP: Record<string, string> = {
  'GET /api/events/:id > 其他承辦人的活動回 404，與不存在的活動相同': '單機版只有一個使用者',
  'PUT /api/events/:id/owner > 更換後原承辦人看不到也改不了這場活動，新承辦人接手，系統管理員仍然看得到': '單機版只有一個使用者',
  'GET /api/events/:id > 未登入回 401，報到人員回 403': '單機版不用登入',
};
