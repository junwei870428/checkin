import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

// 測試用的 tsconfig 不編譯 JSX，路徑轉成 string 讓型別檢查不去讀 .tsx
const { PrizeSaveBar } = await import('../src/web/pages/admin/event/PrizeSaveBar' as string);

const LINE = '第 1 項：別人剛改成「頭獎 iPad」，得獎人 王小明（001001）。你的畫面上是「頭獎 iPad」，得獎人 001002。';

/** 畫面剛出現時的文字，以及每顆按鈕按不按得下去 */
function render(props: object) {
  const el = createElement(PrizeSaveBar, { conflict: null, dup: '', valid: true, dirty: true, busy: false, onSave() {}, onRevert() {}, ...props });
  const html = renderToStaticMarkup(el).replace(/<style[^>]*>.*?<\/style>/g, '');
  const buttons = Object.fromEntries([...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(m => [m[2]!.replace(/<[^>]*>/g, ''), !/\sdisabled=/.test(m[1]!)]));
  return { text: html.replace(/<[^>]*>/g, ''), buttons };
}

describe('獎項分頁最下面的存檔區', () => {
  it('平常是「儲存」和「復原」', () => {
    expect(render({}).buttons).toEqual({ 儲存: true, 復原: true });
  });

  it('撞到同一項時沒有「儲存」可以按，換成兩個選擇，而且剛出現時還按不下去：連按「儲存」的第二下不會蓋掉別人的內容', () => {
    const r = render({ conflict: { conflicts: [LINE], undecided: true } });
    expect(r.text).toContain(LINE);
    expect(r.buttons).toEqual({ 用別人的: false, 照我的存: false });
  });

  it('沒有東西要決定時只說明，「儲存」照常', () => {
    const r = render({ conflict: { conflicts: [LINE], undecided: false }, dirty: false });
    expect(r.text).toContain(LINE);
    expect(r.buttons).toEqual({ 儲存: false, 復原: false });
  });

  it('合併後工號重複，存不進去：說明是哪個工號、先改掉再存', () => {
    const r = render({ conflict: { conflicts: [LINE], undecided: true }, valid: false, dup: '工號 001001 同時填在第 2、3 項' });
    expect(r.text).toContain('工號 001001 同時填在第 2、3 項，一人最多得一項。請先改掉或刪除其中一項，再按「照我的存」');
  });
});
