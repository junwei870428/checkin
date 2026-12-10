import { describe, expect, it } from 'vitest';
import { prizeLines } from '../src/shared/checkin';

describe('prizeLines', () => {
  it('「X獎 品名」拆成兩行，最後一行是補零的編號', () => {
    expect(prizeLines({ no: 2, name: '二獎 氣炸鍋' })).toEqual(['二獎', '氣炸鍋', '(02)']);
    expect(prizeLines({ no: 1, name: '頭獎  iPad Air' })).toEqual(['頭獎', 'iPad Air', '(01)']);
  });

  it('不是「X獎 品名」的名稱整行顯示；三位數編號不截斷', () => {
    expect(prizeLines({ no: 47, name: '保溫瓶' })).toEqual(['保溫瓶', '(47)']);
    expect(prizeLines({ no: 120, name: 'Dirt Devil 廚餘機' })).toEqual(['Dirt Devil 廚餘機', '(120)']);
  });
});
