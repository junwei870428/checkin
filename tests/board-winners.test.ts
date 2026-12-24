import { describe, expect, it } from 'vitest';
import { nextQueue, trackWinners, type Claim, type Winner, type WinnerLog } from '../src/web/pages/board/winners';

/** 一項獎品：no、得獎人、領獎時間（null 是待領獎或還沒抽出） */
const prize = (no: number, winnerName: string | null = null, at: number | null = null): Claim =>
  ({ key: `摸彩:${no}`, stationName: '摸彩', no, name: `${no} 號獎品`, winnerName, winnerDept: null, at, draw: false });
/** 現場抽關卡的獎項：得獎人就是領獎紀錄上的人 */
const drawn = (...x: Parameters<typeof prize>): Claim => ({ ...prize(...x), draw: true });
const names = (xs: Winner[]) => xs.map(x => x.winnerName);
/** 看板依序收到每一份資料，回傳每一次要播誰、最後的排列順序 */
function play(...updates: Claim[][]) {
  let log: WinnerLog | null = null;
  const played = updates.map(u => names((log = trackWinners(log, u)).fresh));
  return { played, order: names(log!.winners) };
}

describe('什麼時候播恭喜畫面', () => {
  it('看板剛打開時不補播，之後得獎人一出現就播一次，本人領獎時不再播', () => {
    const { played } = play(
      [prize(1), prize(2, '王小明'), prize(3, '李小華', 100)],
      [prize(1, '陳美玲'), prize(2, '王小明'), prize(3, '李小華', 100)],
      [prize(1, '陳美玲'), prize(2, '王小明'), prize(3, '李小華', 100)],
      [prize(1, '陳美玲', 200), prize(2, '王小明', 300), prize(3, '李小華', 100)],
    );
    expect(played).toEqual([[], ['陳美玲'], [], []]);
  });

  it('換成另一個人時播新的人；清空時不播，重新填上才再播一次', () => {
    const { played } = play([prize(1)], [prize(1, '王小明')], [prize(1, '李小華')], [prize(1)], [prize(1, '李小華')]);
    expect(played).toEqual([[], ['王小明'], ['李小華'], [], ['李小華']]);
  });

  it('演練領過獎後，清空或換人再填回同一人，一樣再播一次', () => {
    const { played } = play(
      [prize(1)], [prize(1, '王小明')], [prize(1, '王小明', 100)],
      [prize(1)], [prize(1, '王小明', 100)],
      [prize(1, '李小華')], [prize(1, '王小明', 100)],
    );
    expect(played).toEqual([[], ['王小明'], [], [], ['王小明'], ['李小華'], ['王小明']]);
  });

  it('只改獎項名稱或撤銷領獎時不播', () => {
    const { played } = play([prize(1, '王小明', 100)], [{ ...prize(1, '王小明', 100), name: '改名' }], [prize(1, '王小明')]);
    expect(played).toEqual([[], [], []]);
  });

  it('現場抽：刷卡登記的當下播；撤銷後重新登記再播一次', () => {
    const { played } = play([drawn(1)], [drawn(1, '王小明', 100)], [drawn(1)], [drawn(1, '王小明', 200)]);
    expect(played).toEqual([[], ['王小明'], [], ['王小明']]);
  });

  it('現場抽：演練紀錄在正式開始後消失、轉成正式又出現時不重播', () => {
    const { played } = play([drawn(1)], [drawn(1, '王小明', 100)], [drawn(1)], [drawn(1, '王小明', 100)]);
    expect(played).toEqual([[], ['王小明'], [], []]);
  });

  it('斷線期間出現的得獎人恢復後不補播，但排在最前面；之後的照常播', () => {
    const opened = trackWinners(null, [prize(1), prize(2, '王小明', 100), prize(3)]);
    const back = trackWinners(opened, [prize(1), prize(2, '王小明', 100), prize(3, '李小華')], true);
    expect([names(back.fresh), names(back.winners)]).toEqual([[], ['李小華', '王小明']]);
    expect(names(trackWinners(back, [prize(1, '陳美玲'), prize(2, '王小明', 100), prize(3, '李小華')]).fresh)).toEqual(['陳美玲']);
  });
});

describe('得獎人的排列順序', () => {
  it('最新得獎的在最前面，領獎不會改變順序', () => {
    const { order } = play(
      [prize(1), prize(2), prize(3)],
      [prize(1), prize(2), prize(3, '王小明')],
      [prize(1, '李小華'), prize(2), prize(3, '王小明')],
      [prize(1, '李小華'), prize(2, '陳美玲'), prize(3, '王小明')],
      [prize(1, '李小華', 100), prize(2, '陳美玲'), prize(3, '王小明', 200)],
    );
    expect(order).toEqual(['陳美玲', '李小華', '王小明']);
  });

  it('剛打開時待領獎的排前面，已領的依領獎時間由新到舊', () => {
    expect(play([prize(1, '甲', 100), prize(2, '乙'), prize(3, '丙', 300), prize(4, '丁')]).order).toEqual(['乙', '丁', '丙', '甲']);
  });
});

describe('待播的恭喜畫面', () => {
  const opened = trackWinners(null, [prize(1), prize(2), prize(3)]);
  const three = trackWinners(opened, [prize(1, '甲'), prize(2, '乙'), prize(3, '丙')]);

  it('一次存好多位時依序播，最大的獎（編號最小）壓軸，跟大字報停在同一人', () => {
    expect(names(nextQueue([], three))).toEqual(['丙', '乙', '甲']);
    expect(three.winners[0]!.winnerName).toBe('甲');
  });

  it('還沒播到就被換掉或清空的人不播，換上的人接在後面', () => {
    const fixed = trackWinners(three, [prize(1, '甲'), prize(2, '丁'), prize(3)]);
    expect(names(nextQueue(nextQueue([], three), fixed))).toEqual(['甲', '丁']);
  });
});
