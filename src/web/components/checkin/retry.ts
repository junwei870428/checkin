import { ApiError } from '../../apiError';

/**
 * 連線卡住或斷掉時換一條新連線重送，其他錯誤直接丟出。
 * 呼叫端要每次帶同一個 clientId，伺服器才會把重送認成同一筆，不會多登記。
 */
export async function retryOnNetwork<T>(send: () => Promise<T>, tries: number, onRetry?: () => void): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await send();
    } catch (e) {
      if (i >= tries || !(e instanceof ApiError && e.status === 0)) throw e;
      onRetry?.();
    }
  }
}
