import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/web/apiError';
import { retryOnNetwork } from '../src/web/components/checkin/retry';

const network = () => new ApiError(0, 'network', '無法連線');

describe('retryOnNetwork', () => {
  it('連線失敗會重送，成功就回傳結果', async () => {
    let calls = 0;
    let retries = 0;
    const res = await retryOnNetwork(async () => {
      calls++;
      if (calls < 3) throw network();
      return 'ok';
    }, 6, () => retries++);
    expect(res).toBe('ok');
    expect(calls).toBe(3);
    expect(retries).toBe(2);
  });

  it('次數用完就丟出最後的連線錯誤', async () => {
    let calls = 0;
    await expect(retryOnNetwork(async () => { calls++; throw network(); }, 6)).rejects.toMatchObject({ status: 0 });
    expect(calls).toBe(6);
  });

  it('伺服器回的錯誤不重送', async () => {
    let calls = 0;
    await expect(retryOnNetwork(async () => { calls++; throw new ApiError(400, 'need_prize_no', '請輸入'); }, 6))
      .rejects.toMatchObject({ code: 'need_prize_no' });
    expect(calls).toBe(1);
  });
});
