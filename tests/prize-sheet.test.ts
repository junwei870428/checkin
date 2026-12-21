import { describe, expect, it } from 'vitest';
import { utils } from 'xlsx';
import { parsePrizeWorkbook, prizeTemplate } from '../src/web/prizeSheet';

const book = (rows: unknown[][]) => {
  const wb = utils.book_new();
  utils.book_append_sheet(wb, utils.aoa_to_sheet(rows), 'S');
  return wb;
};

describe('parsePrizeWorkbook', () => {
  it('讀取編號、獎項與工號，工號空白表示還沒抽出，略過空白列', () => {
    const r = parsePrizeWorkbook(book([['編號', '獎項名稱', '得獎工號'], [1, '頭獎', '001023'], [], [47, '保溫瓶', '']]));
    expect(r).toEqual({ ok: true, prizes: [{ no: 1, name: '頭獎', winner: '001023' }, { no: 47, name: '保溫瓶', winner: null }] });
  });

  it('沒有工號欄時全部當作還沒抽出', () => {
    expect(parsePrizeWorkbook(book([['項次', '獎品'], [2, '腳踏車']]))).toEqual({ ok: true, prizes: [{ no: 2, name: '腳踏車', winner: null }] });
  });

  it('缺欄位或編號不是正整數時回傳錯誤', () => {
    expect(parsePrizeWorkbook(book([['工號'], ['001']]))).toMatchObject({ ok: false, error: expect.stringContaining('找不到這些欄位：編號、獎項') });
    expect(parsePrizeWorkbook(book([['編號', '獎項'], ['A', 'x']]))).toEqual({ ok: false, error: '第 2 列的編號「A」不是正整數' });
    expect(parsePrizeWorkbook(book([]))).toEqual({ ok: false, error: '檔案裡沒有資料' });
  });

  it('獎項名稱超過 100 個字時指出哪一列，100 個字可以匯入', () => {
    expect(parsePrizeWorkbook(book([['編號', '獎項'], [1, 'A'.repeat(100)], [2, 'B'.repeat(101)]]))).toEqual({ ok: false, error: '第 3 列的獎項名稱太長（101 個字，最多 100 個字）' });
    expect(parsePrizeWorkbook(book([['編號', '獎項'], [1, 'A'.repeat(100)]]))).toMatchObject({ ok: true });
  });

  it('現場抽的關卡下載時工號欄標成領獎工號，重新匯入時不會當成得獎人', () => {
    const wb = prizeTemplate([{ no: 1, name: '禮券', winner: '002001' }], true);
    expect(utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 })[0]).toEqual(['編號', '獎項', '領獎工號（現場抽自動登記，匯入時不會用到）', '姓名', '部門']);
    expect(parsePrizeWorkbook(wb)).toEqual({ ok: true, prizes: [{ no: 1, name: '禮券', winner: null }] });
  });

  it('下載的檔案有得獎人的工號、姓名與部門，重新匯入時不讀姓名、部門', () => {
    const wb = prizeTemplate([{ no: 1, name: '禮券', winner: '002001', winnerName: '王小明', winnerDept: '資訊室' }, { no: 2, name: '耳機', winner: null }]);
    expect(utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' })).toEqual([
      ['編號', '獎項', '工號', '姓名', '部門'], [1, '禮券', '002001', '王小明', '資訊室'], [2, '耳機', '', '', ''],
    ]);
    expect(parsePrizeWorkbook(wb)).toEqual({ ok: true, prizes: [{ no: 1, name: '禮券', winner: '002001' }, { no: 2, name: '耳機', winner: null }] });
  });

  it('下載的檔案可以原樣匯入', () => {
    const prizes = [{ no: 3, name: '禮券', winner: '002001' }, { no: 4, name: '耳機', winner: null }];
    expect(parsePrizeWorkbook(prizeTemplate(prizes))).toEqual({ ok: true, prizes });
  });
});
