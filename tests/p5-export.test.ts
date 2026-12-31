import { describe, expect, it } from 'vitest';
import { read, utils, write } from 'xlsx';
import type { EventRoster } from '../src/shared/reports';
import { buildRosterWorkbook, sheetName, VOID_COLUMNS, voidRows, winnerRows, winnersWorkbook } from '../src/web/export';

const AT = new Date(2026, 11, 24, 18, 30).getTime();

const roster: EventRoster = {
  stations: [
    { id: 'a', name: '入場報到', kind: 'checkin' },
    { id: 'b', name: '領取禮品', kind: 'gift' },
  ],
  people: [
    { empNo: '003', name: '陳大同', plant: '台中廠', dept: '人資室', adhoc: false, former: null, passes: {} },
    { empNo: '001023', name: '王小明', plant: '台中廠', dept: '資訊室', adhoc: false, former: null, passes: { a: { id: 's', at: AT, by: 'XMAS-02', byHolder: '李小華', byUser: false, manual: true, prize: null }, b: { id: 's', at: AT, by: 'XMAS-01', byHolder: '王大明', byUser: false, manual: false, prize: null } } },
    { empNo: '002', name: '李小華', plant: '台中廠', dept: '資訊室', adhoc: false, former: null, passes: { a: { id: 's', at: AT, by: 'XMAS-01', byHolder: '', byUser: false, manual: false, prize: null } } },
    { empNo: '004', name: '林美玲', plant: '高雄廠', dept: '資訊室', adhoc: true, former: null, passes: { a: { id: 's', at: AT, by: 'XMAS-01', byHolder: '', byUser: false, manual: false, prize: null } } },
    { empNo: '005', name: '張志明', plant: '高雄廠', dept: '資訊室', adhoc: true, former: 'inactive', passes: { b: { id: 's', at: AT, by: 'XMAS-01', byHolder: '', byUser: false, manual: false, prize: null } } },
    { empNo: '006', name: '周小芬', plant: '高雄廠', dept: '資訊室', adhoc: false, former: 'out_of_scope', passes: { a: { id: 's', at: AT, by: 'XMAS-01', byHolder: '', byUser: false, manual: false, prize: null } } },
  ],
  voids: [
    {
      empNo: '003', name: '陳大同', plant: '台中廠', dept: '人資室', stationId: 'a',
      at: AT, by: 'XMAS-01', byHolder: '王大明', voidedAt: AT + 5 * 60_000, voidedBy: 'amy', voidedByHolder: '林承辦',
    },
    {
      empNo: '001023', name: '王小明', plant: '台中廠', dept: '資訊室', stationId: 'b',
      at: AT, by: 'amy', byHolder: '林承辦', voidedAt: new Date(2027, 0, 2, 9, 5).getTime(), voidedBy: 'XMAS-02', voidedByHolder: '',
    },
  ],
};

function roundTrip(r: EventRoster) {
  return read(write(buildRosterWorkbook(r), { bookType: 'xlsx', type: 'array' }), { type: 'array' });
}

describe('buildRosterWorkbook', () => {
  it('統計工作表依廠別、部門列出應到與各關卡通過數，含廠別小計與合計，已停用或不在目前名單的人也算', () => {
    const wb = roundTrip(roster);
    expect(wb.SheetNames).toEqual(['統計', '撤銷紀錄', '入場報到', '領取禮品']);
    expect(utils.sheet_to_json(wb.Sheets['統計'], { header: 1 })).toEqual([
      ['廠別', '部門', '應到', '入場報到', '入場報到比例', '領取禮品', '領取禮品比例'],
      ['台中廠', '人資室', 1, 0, '0%', 0, '0%'],
      ['台中廠', '資訊室', 2, 2, '100%', 1, '50%'],
      ['台中廠 小計', '', 3, 2, '67%', 1, '33%'],
      ['高雄廠', '資訊室', 3, 2, '67%', 1, '33%'],
      ['高雄廠 小計', '', 3, 2, '67%', 1, '33%'],
      ['合計', '', 6, 4, '67%', 2, '33%'],
    ]);
  });

  it('每個關卡一張名單，工號維持文字（保留前導零），時間含年份，標示已停用或不在目前名單的人', () => {
    const ws = roundTrip(roster).Sheets['領取禮品'];
    expect(utils.sheet_to_json(ws, { header: 1, defval: '' })).toEqual([
      ['廠別', '部門', '工號', '姓名', '狀態', '時間', '處理帳號', '處理人員', '手動處理', '臨時加入', '人員狀態'],
      ['台中廠', '人資室', '003', '陳大同', '未通過', '', '', '', '', '', ''],
      ['台中廠', '資訊室', '001023', '王小明', '已通過', '2026/12/24 18:30', 'XMAS-01', '王大明', '', '', ''],
      ['台中廠', '資訊室', '002', '李小華', '未通過', '', '', '', '', '', ''],
      ['高雄廠', '資訊室', '004', '林美玲', '未通過', '', '', '', '', '是', ''],
      ['高雄廠', '資訊室', '005', '張志明', '已通過', '2026/12/24 18:30', 'XMAS-01', '', '', '是', '已停用'],
      ['高雄廠', '資訊室', '006', '周小芬', '未通過', '', '', '', '', '', '不在目前名單'],
    ]);
    expect(ws.C3).toMatchObject({ t: 's', v: '001023' });
    expect(utils.sheet_to_json(roundTrip(roster).Sheets['入場報到'], { header: 1 })[2]).toEqual(
      ['台中廠', '資訊室', '001023', '王小明', '已通過', '2026/12/24 18:30', 'XMAS-02', '李小華', '是', '', ''],
    );
  });

  it('撤銷紀錄工作表列出每筆被撤銷的紀錄：關卡名稱、原本與撤銷的時間、帳號與人員，工號維持文字', () => {
    const ws = roundTrip(roster).Sheets['撤銷紀錄'];
    expect(utils.sheet_to_json(ws, { header: 1, defval: '' })).toEqual([
      ['廠別', '部門', '工號', '姓名', '關卡', '原刷卡時間', '原處理帳號', '原處理人員', '撤銷時間', '撤銷帳號', '撤銷人員'],
      ['台中廠', '人資室', '003', '陳大同', '入場報到', '2026/12/24 18:30', 'XMAS-01', '王大明', '2026/12/24 18:35', 'amy', '林承辦'],
      ['台中廠', '資訊室', '001023', '王小明', '領取禮品', '2026/12/24 18:30', 'amy', '林承辦', '2027/1/2 09:05', 'XMAS-02', ''],
    ]);
    expect(ws.C3).toMatchObject({ t: 's', v: '001023' });
    expect([VOID_COLUMNS, ...voidRows(roster)]).toEqual(utils.sheet_to_json(ws, { header: 1, defval: '' }));
  });

  it('範圍內沒有人、也沒有撤銷紀錄時仍產生統計、撤銷紀錄與各關卡的標題列', () => {
    const wb = roundTrip({ ...roster, people: [], voids: [] });
    expect(utils.sheet_to_json(wb.Sheets['撤銷紀錄'], { header: 1 })).toHaveLength(1);
    expect(utils.sheet_to_json(wb.Sheets['統計'], { header: 1 })).toEqual([
      ['廠別', '部門', '應到', '入場報到', '入場報到比例', '領取禮品', '領取禮品比例'],
      ['合計', '', 0, 0, '', 0, ''],
    ]);
    expect(utils.sheet_to_json(wb.Sheets['入場報到'], { header: 1 })).toHaveLength(1);
  });
});

describe('winnerRows', () => {
  const row = (no: number, name: string, winner: string | null, claimedAt: number | null = null) =>
    ({ no, name, winner, winnerName: winner && `姓名${winner}`, winnerDept: winner && '資訊室', claimedAt });
  const stations = [
    { station: '摸彩', prizes: [row(1, '頭獎', '001023'), row(2, '二獎', '002', AT), row(3, '三獎', null), row(4, '二獎', '003')] },
    { station: '扭蛋', prizes: [row(1, '小獎', '004', AT)] },
  ];

  it('依關卡排列，同一個獎項的人排在一起，沒有得獎人的名額不列', () => {
    expect(winnerRows(stations, false)).toEqual([
      ['摸彩', '頭獎', 1, '001023', '姓名001023', '資訊室', '未領', ''],
      ['摸彩', '二獎', 2, '002', '姓名002', '資訊室', '已領', '2026/12/24 18:30'],
      ['摸彩', '二獎', 4, '003', '姓名003', '資訊室', '未領', ''],
      ['扭蛋', '小獎', 1, '004', '姓名004', '資訊室', '已領', '2026/12/24 18:30'],
    ]);
  });

  it('可以只列還沒領獎的人', () => {
    expect(winnerRows(stations, true).map(r => r[3])).toEqual(['001023', '003']);
  });

  it('工號在 Excel 裡維持文字，保留開頭的 0', () => {
    const wb = read(write(winnersWorkbook(winnerRows(stations, false)), { bookType: 'xlsx', type: 'array' }), { type: 'array' });
    expect(wb.Sheets['得獎名單'].D2).toMatchObject({ t: 's', v: '001023' });
  });
});

describe('sheetName', () => {
  it('去掉 Excel 不允許的字元、限 31 字，重複時加編號且不分大小寫', () => {
    const used = new Set<string>();
    const long = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三';
    expect(sheetName('統計', used)).toBe('統計');
    expect(sheetName('統計', used)).toBe('統計(2)');
    expect(sheetName("'領取/禮品:[VIP]*?'", used)).toBe('領取禮品VIP');
    expect(sheetName('Gift', used)).toBe('Gift');
    expect(sheetName('gift', used)).toBe('gift(2)');
    expect(sheetName(long, used)).toBe(long.slice(0, 31));
    expect(sheetName(long, used)).toBe(`${long.slice(0, 28)}(2)`);
    expect(sheetName('[]', used)).toBe('工作表');
  });

  it('重名的關卡各自有工作表，檔案可以正常寫出', () => {
    const r: EventRoster = {
      ...roster,
      stations: [...roster.stations, { id: 'c', name: '統計', kind: 'gift' }, { id: 'd', name: '入場報到', kind: 'gift' }, { id: 'e', name: '撤銷紀錄', kind: 'gift' }],
    };
    expect(roundTrip(r).SheetNames).toEqual(['統計', '撤銷紀錄', '入場報到', '領取禮品', '統計(2)', '入場報到(2)', '撤銷紀錄(2)']);
  });
});
