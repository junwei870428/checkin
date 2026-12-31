import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/web/apiError';
import { failedMessage, registeredMessage } from '../src/web/registerWinner';

const result = (already: boolean) => ({
  prize: { no: 5, name: '三獎' }, employee: { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' }, already, assigned: 4, quota: 10,
});

describe('登記得獎人的結果訊息', () => {
  it('成功時顯示獎項與得獎人', () => {
    expect(registeredMessage(result(false))).toEqual({ kind: 'ok', title: '已登記「三獎」', person: '王小明', detail: '資訊室｜台中廠｜001023｜第 5 項' });
  });

  it('重送同一個人時說明已經登記，不當成錯誤', () => {
    expect(registeredMessage(result(true))).toMatchObject({ kind: 'dup', title: '已經登記在「三獎」，不用再登記', person: '王小明' });
  });

  it('額滿、已得獎、查無工號、斷線各有不同的標題，並顯示伺服器的說明', () => {
    const f = (status: number, code: string) => failedMessage(new ApiError(status, code, '說明'));
    expect(f(409, 'prize_full')).toEqual({ kind: 'full', title: '名額已滿，沒有登記', person: null, detail: '說明' });
    expect(f(409, 'already_won')).toMatchObject({ kind: 'dup', title: '已經得過獎，沒有登記' });
    expect(f(404, 'not_found')).toMatchObject({ kind: 'error', title: '查無工號，沒有登記' });
    expect(f(0, 'network')).toMatchObject({ kind: 'error', title: '連線失敗，請再掃一次' });
    expect(f(409, 'inactive')).toMatchObject({ kind: 'error', title: '沒有登記', detail: '說明' });
    expect(failedMessage(new Error('x'))).toMatchObject({ kind: 'error', detail: '系統發生錯誤，請再掃一次' });
  });
});
