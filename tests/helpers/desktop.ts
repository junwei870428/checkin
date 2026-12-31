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
  ['GET', /^\/api\/events(\/[^/?]+)?$/],
  ['POST', /^\/api\/events$/],
  ['PUT', /^\/api\/events\/[^/]+$/],
  ['DELETE', /^\/api\/events\/[^/]+$/],
  ['POST', /^\/api\/events\/[^/]+\/(rehearsal|open-now|close|promote-rehearsal|clear-rehearsal|members(\/(preview|add))?)$/],
  ['GET', /^\/api\/events\/[^/]+\/(logs|members\/lookup(\?.*)?)$/],
  ['DELETE', /^\/api\/events\/[^/]+\/members\/[^/]+$/],
  ['GET', /^\/api\/(scope-options|employees)(\?.*)?$/],
  ['POST', /^\/api\/employees(\/import\/(preview|commit))?$/],
  ['PATCH', /^\/api\/employees\/[^/]+$/],
  ['GET', /^\/api\/(employees\/import-logs|audit-logs)$/],
  ['GET', /^\/api\/events\/[^/]+\/(summary(\?.*)?|breakdown|roster)$/],
  ['GET', /^\/api\/events\/[^/]+\/stations\/[^/]+\/prizes$/],
  ['PUT', /^\/api\/events\/[^/]+\/stations\/[^/]+\/prizes$/],
  ['POST', /^\/api\/events\/[^/]+\/stations\/[^/]+\/winners$/],
  ['DELETE', /^\/api\/events\/[^/]+\/stations\/[^/]+\/winners\/[^/]+$/],
  ['GET', /^\/api\/events\/[^/]+\/board(\/images\/[^/]+)?$/],
  ['POST', /^\/api\/events\/[^/]+\/board(\/images)?$/],
  ['PUT', /^\/api\/events\/[^/]+\/board\/(theme|draft)(\?.*)?$/],
  ['DELETE', /^\/api\/events\/[^/]+\/board\/(draft(\?.*)?|images\/[^/]+)$/],
  // WebSocket（/live）在 Rust 測試檢查
  ['GET', /^\/api\/board\/[^/]+(\/images\/[^/]+)?$/],
  // 帶 pending 的是手機回報離線筆數，單機版沒有
  ['GET', /^\/api\/(events\/[^/]+\/)?checkin\/(context|people|passed(\?(?!.*pending=).*)?|stations\/[^/]+\/prizes\/[^/]+)$/],
  ['POST', /^\/api\/(events\/[^/]+\/)?checkin\/(scan|void)$/],
];

export const isPorted = (method: string, path: string) => PORTED.some(([m, re]) => m === method && re.test(path));

const ONE_CONNECTION = '單機版只有一條資料庫連線，檢查與寫入之間不會有別的寫入';

/** 單機版不適用的案例，用完整的測試名稱對應 */
export const NOT_IN_DESKTOP: Record<string, string> = {
  'PATCH /api/employees/:empNo > 只寫入請求有帶的欄位：寫入前被別人停用或改了廠別時，不會把別人的修改寫回舊值': ONE_CONNECTION,
  'POST /api/events/:id/open-now > 檢查之後、寫入之前活動被別人結束時回 409，開始時間不會晚於結束時間': ONE_CONNECTION,
  'PUT /api/events/:id > 檢查版本之後、寫入之前被別人搶先修改時，整個請求不寫入並回 409': ONE_CONNECTION,
  '臨時加入人員 > 加入途中活動設定被別人改掉時回 409，不會留下跨過範圍類型變更的臨時加入紀錄': ONE_CONNECTION,
  'POST /api/employees/import/commit > 500 人匯入只用 5 個 D1 查詢，不會因為有未結束的活動而增加': '單機版沒有 D1 的查詢用量',
  '臨時加入人員 > 查無工號回 404、已停用回 400，並請承辦人找系統管理員；已在範圍內回 409；都不寫入': '單機版的人可以自己改員工資料，訊息跟系統管理員看到的相同',
  'POST /api/checkin/scan > 另一台裝置在檢核後、寫入前搶先寫入時，由唯一索引擋下並回傳對方的紀錄': ONE_CONNECTION,
  'POST /api/checkin/scan > 無法通過的原因 > 請求剛好跨過結束時間時回傳活動已結束': '單機版一次請求只看一次時間',
  '登入與權限 > 活動結束超過補送寬限時間後，所有報到 API 回 401': '單機版沒有報到帳號，不用登入',
};
