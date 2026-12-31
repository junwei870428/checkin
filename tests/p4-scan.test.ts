import { describe, expect, it } from 'vitest';
import { decideScan as decide, type ActiveScan, type ScanSnapshot } from '../src/worker/scan';

/** 每次判斷的輸入與結果，最後存成檔案給單機版的 Rust 測試比對 */
const cases: unknown[] = [];
const decideScan: typeof decide = (s, now, receivedAt = now, opts = {}) => {
  const result = decide(s, now, receivedAt, opts);
  const draw = s.draw && { ...s.draw, names: Object.fromEntries(s.draw.names) };
  cases.push({ snapshot: { ...s, draw }, now, receivedAt, allowEnded: !!opts.allowEnded, result });
  return result;
};

const NOW = 1_800_000_000_000;
const HOUR = 3600_000;
const EMP = { empNo: '001023', name: '王小明', dept: '資訊室', plant: '台中廠' };

function snap(o: Partial<Omit<ScanSnapshot, 'event'>> & { event?: Partial<ScanSnapshot['event']> } = {}): ScanSnapshot {
  return {
    station: { id: 'ck', kind: 'checkin', requireCheckin: false, giftMode: 'souvenir', giftQuantity: null },
    prize: null,
    draw: null,
    issued: { formal: 0, rehearsal: 0 },
    employee: { ...EMP, active: 1 },
    isMember: false,
    isAdhoc: false,
    activeScans: [],
    ...o,
    event: { startAt: NOW - HOUR, endAt: NOW + HOUR, rehearsal: false, scope: { type: 'all' }, ...o.event },
  };
}

const GIFT = { id: 'gift', kind: 'gift', requireCheckin: true, giftMode: 'souvenir', giftQuantity: null } as const;
const PRIZE_ST = { ...GIFT, giftMode: 'prize' } as const;
const P47 = { no: 47, name: '保溫瓶' };
const PRE_START = { startAt: NOW + HOUR, endAt: NOW + 2 * HOUR };

function scan(o: Partial<ActiveScan> = {}): ActiveScan {
  return { stationId: 'ck', stationKind: 'checkin', rehearsal: false, scannedAt: NOW - 60_000, byAccount: 'XMAS-03', byHolder: '王小明', prizeNo: null, ...o };
}

describe('decideScan', () => {
  it('進行中且全部通過時寫入正式紀錄', () => {
    expect(decideScan(snap(), NOW)).toEqual({ kind: 'insert', rehearsal: false, employee: EMP, prize: null });
  });

  it('活動已結束時拒絕，比查無此工號優先', () => {
    expect(decideScan(snap({ employee: null }), NOW + HOUR)).toEqual({ kind: 'reject', reason: 'ended', rehearsal: false });
  });

  it('結束時間優先於演練模式', () => {
    const s = snap({ event: { startAt: NOW + HOUR, endAt: NOW, rehearsal: true } });
    expect(decideScan(s, NOW)).toEqual({ kind: 'reject', reason: 'ended', rehearsal: false });
  });

  it('補登（allowEnded）：活動結束後仍寫入正式紀錄，其他檢核照常', () => {
    const END = NOW + HOUR;
    const opts = { allowEnded: true };
    expect(decideScan(snap(), END, END, opts)).toEqual({ kind: 'insert', rehearsal: false, employee: EMP, prize: null });
    expect(decideScan(snap({ event: { rehearsal: true } }), END, END, opts)).toEqual({ kind: 'insert', rehearsal: false, employee: EMP, prize: null });
    expect(decideScan(snap({ employee: null }), END, END, opts)).toEqual({ kind: 'reject', reason: 'not_found', rehearsal: false });
    expect(decideScan(snap({ activeScans: [scan()] }), END, END, opts)).toMatchObject({ kind: 'dup', rehearsal: false });
    expect(decideScan(snap({ station: GIFT }), END, END, opts)).toMatchObject({ kind: 'reject', reason: 'need_checkin' });
    expect(decideScan(snap({ station: GIFT, activeScans: [scan({ rehearsal: true })] }), END, END, opts)).toMatchObject({ kind: 'reject', reason: 'need_checkin' });
  });

  it('補登不影響開始前的判斷：尚未開始仍拒絕，演練中仍是演練紀錄', () => {
    const opts = { allowEnded: true };
    expect(decideScan(snap({ event: PRE_START }), NOW, NOW, opts)).toEqual({ kind: 'reject', reason: 'not_started', rehearsal: false });
    expect(decideScan(snap({ event: { ...PRE_START, rehearsal: true } }), NOW, NOW, opts)).toEqual({ kind: 'insert', rehearsal: true, employee: EMP, prize: null });
  });

  it('尚未開始且沒開演練模式時拒絕，比查無此工號優先', () => {
    const s = snap({ event: PRE_START, employee: null });
    expect(decideScan(s, NOW)).toEqual({ kind: 'reject', reason: 'not_started', rehearsal: false });
  });

  it('尚未開始但開了演練模式時寫入演練紀錄', () => {
    const s = snap({ event: { ...PRE_START, rehearsal: true } });
    expect(decideScan(s, NOW)).toEqual({ kind: 'insert', rehearsal: true, employee: EMP, prize: null });
  });

  it('開始時間前刷的紀錄在活動開始後才送到時寫入演練紀錄，活動還沒開始就送到則拒絕', () => {
    const s = snap({ event: PRE_START });
    expect(decideScan(s, NOW, NOW + HOUR)).toEqual({ kind: 'insert', rehearsal: true, employee: EMP, prize: null });
    expect(decideScan(s, NOW, NOW + HOUR - 1)).toEqual({ kind: 'reject', reason: 'not_started', rehearsal: false });
  });

  it('開始後演練模式失效，寫入正式紀錄', () => {
    expect(decideScan(snap({ event: { rehearsal: true } }), NOW)).toEqual({ kind: 'insert', rehearsal: false, employee: EMP, prize: null });
  });

  it('查無此工號', () => {
    expect(decideScan(snap({ employee: null }), NOW)).toEqual({ kind: 'reject', reason: 'not_found', rehearsal: false });
  });

  it('演練中被拒也標示為演練', () => {
    const s = snap({ event: { ...PRE_START, rehearsal: true }, employee: null });
    expect(decideScan(s, NOW)).toEqual({ kind: 'reject', reason: 'not_found', rehearsal: true });
  });

  it('停用比不在範圍優先', () => {
    const s = snap({ employee: { ...EMP, active: 0 }, event: { scope: { type: 'plants', plants: ['高雄廠'] } } });
    expect(decideScan(s, NOW)).toEqual({ kind: 'reject', reason: 'inactive', rehearsal: false, employee: EMP });
  });

  it.each([
    ['plants', { type: 'plants', plants: ['高雄廠'] }, false],
    ['depts 同名部門不同廠', { type: 'depts', depts: [['高雄廠', '資訊室']] }, false],
    ['list 不在名單', { type: 'list' }, false],
  ] as const)('不在參加範圍：%s', (_, scope, isMember) => {
    const s = snap({ event: { scope: scope as ScanSnapshot['event']['scope'] }, isMember });
    expect(decideScan(s, NOW)).toEqual({ kind: 'reject', reason: 'out_of_scope', rehearsal: false, employee: EMP });
  });

  it('list 範圍內的名單成員可通過', () => {
    expect(decideScan(snap({ event: { scope: { type: 'list' } }, isMember: true }), NOW).kind).toBe('insert');
  });

  it.each([
    ['plants', { type: 'plants', plants: ['高雄廠'] }],
    ['depts', { type: 'depts', depts: [['高雄廠', '資訊室']] }],
    ['list', { type: 'list' }],
  ] as const)('不符合範圍規則但臨時加入的人可通過：%s', (_, scope) => {
    const s = snap({ event: { scope: scope as ScanSnapshot['event']['scope'] }, isAdhoc: true });
    expect(decideScan(s, NOW).kind).toBe('insert');
  });

  it('臨時加入的人停用後仍不能通過', () => {
    const s = snap({ employee: { ...EMP, active: 0 }, event: { scope: { type: 'plants', plants: ['高雄廠'] } }, isAdhoc: true });
    expect(decideScan(s, NOW)).toMatchObject({ kind: 'reject', reason: 'inactive' });
  });

  it('不在範圍比重複優先', () => {
    const s = snap({ event: { scope: { type: 'list' } }, activeScans: [scan()] });
    expect(decideScan(s, NOW)).toMatchObject({ kind: 'reject', reason: 'out_of_scope' });
  });

  it('同一關卡已有紀錄時回傳第一次通過的時間與帳號', () => {
    const s = snap({ activeScans: [scan({ scannedAt: 123, byAccount: 'XMAS-03' })] });
    expect(decideScan(s, NOW)).toEqual({ kind: 'dup', rehearsal: false, employee: EMP, previous: { scannedAt: 123, byAccount: 'XMAS-03', byHolder: '王小明' }, prize: null });
  });

  it('其他關卡的紀錄不算重複', () => {
    const s = snap({ activeScans: [scan({ stationId: 'gift', stationKind: 'gift' })] });
    expect(decideScan(s, NOW).kind).toBe('insert');
  });

  it('重複比尚未完成入場報到優先', () => {
    const s = snap({ station: GIFT, activeScans: [scan({ stationId: 'gift', stationKind: 'gift' })] });
    expect(decideScan(s, NOW).kind).toBe('dup');
  });

  it('領取關卡需先報到而沒有入場紀錄時拒絕', () => {
    expect(decideScan(snap({ station: GIFT }), NOW)).toEqual({ kind: 'reject', reason: 'need_checkin', rehearsal: false, employee: EMP });
  });

  it('已完成入場報到可領取', () => {
    expect(decideScan(snap({ station: GIFT, activeScans: [scan()] }), NOW).kind).toBe('insert');
  });

  it('領取關卡沒設定需先報到時直接通過', () => {
    expect(decideScan(snap({ station: { ...GIFT, requireCheckin: false } }), NOW).kind).toBe('insert');
  });

  it('入場報到關卡不看需先報到設定', () => {
    expect(decideScan(snap({ station: { id: 'ck', kind: 'checkin', requireCheckin: true, giftMode: 'souvenir', giftQuantity: null } }), NOW).kind).toBe('insert');
  });

  describe('正式與演練紀錄互不比對', () => {
    const rehearsalEvent = { ...PRE_START, rehearsal: true };

    it('演練中，正式紀錄不算重複', () => {
      expect(decideScan(snap({ event: rehearsalEvent, activeScans: [scan()] }), NOW)).toMatchObject({ kind: 'insert', rehearsal: true });
    });

    it('演練中，演練紀錄算重複', () => {
      const s = snap({ event: rehearsalEvent, activeScans: [scan({ rehearsal: true })] });
      expect(decideScan(s, NOW)).toMatchObject({ kind: 'dup', rehearsal: true });
    });

    it('正式時，演練紀錄不算重複', () => {
      expect(decideScan(snap({ activeScans: [scan({ rehearsal: true })] }), NOW)).toMatchObject({ kind: 'insert', rehearsal: false });
    });

    it('正式時，只有演練入場紀錄不能領取', () => {
      const s = snap({ station: GIFT, activeScans: [scan({ rehearsal: true })] });
      expect(decideScan(s, NOW)).toMatchObject({ kind: 'reject', reason: 'need_checkin' });
    });

    it('演練中，演練入場紀錄可領取演練', () => {
      const s = snap({ event: rehearsalEvent, station: GIFT, activeScans: [scan({ rehearsal: true })] });
      expect(decideScan(s, NOW)).toMatchObject({ kind: 'insert', rehearsal: true });
    });

    it('演練中，只有正式入場紀錄不能領取', () => {
      const s = snap({ event: rehearsalEvent, station: GIFT, activeScans: [scan()] });
      expect(decideScan(s, NOW)).toMatchObject({ kind: 'reject', reason: 'need_checkin', rehearsal: true });
    });
  });

  describe('紀念品數量', () => {
    const LIMITED = { ...GIFT, requireCheckin: false, giftQuantity: 2 };

    it('還有剩時寫入', () => {
      expect(decideScan(snap({ station: LIMITED, issued: { formal: 1, rehearsal: 0 } }), NOW)).toMatchObject({ kind: 'insert' });
    });

    it('發完時拒絕', () => {
      expect(decideScan(snap({ station: LIMITED, issued: { formal: 2, rehearsal: 0 } }), NOW))
        .toEqual({ kind: 'reject', reason: 'sold_out', rehearsal: false, employee: EMP });
    });

    it('已領過的人顯示重複，不顯示發完', () => {
      const s = snap({ station: LIMITED, issued: { formal: 2, rehearsal: 0 }, activeScans: [scan({ stationId: 'gift', stationKind: 'gift' })] });
      expect(decideScan(s, NOW).kind).toBe('dup');
    });

    it('演練只算演練紀錄的數量', () => {
      const ev = { ...PRE_START, rehearsal: true };
      expect(decideScan(snap({ event: ev, station: LIMITED, issued: { formal: 0, rehearsal: 2 } }), NOW)).toMatchObject({ kind: 'reject', reason: 'sold_out', rehearsal: true });
      expect(decideScan(snap({ event: ev, station: LIMITED, issued: { formal: 2, rehearsal: 0 } }), NOW)).toMatchObject({ kind: 'insert', rehearsal: true });
    });

    it('入場報到關卡與不限數量的關卡不檢查數量', () => {
      expect(decideScan(snap({ issued: { formal: 99, rehearsal: 0 }, station: { id: 'ck', kind: 'checkin', requireCheckin: false, giftMode: 'souvenir', giftQuantity: 1 } }), NOW).kind).toBe('insert');
      expect(decideScan(snap({ station: { ...GIFT, requireCheckin: false }, issued: { formal: 99, rehearsal: 0 } }), NOW).kind).toBe('insert');
    });
  });

  describe('獎項', () => {
    const ST = { ...PRIZE_ST, requireCheckin: false };

    it('得獎人寫入並帶出獎項', () => {
      expect(decideScan(snap({ station: ST, prize: P47 }), NOW)).toEqual({ kind: 'insert', rehearsal: false, employee: EMP, prize: P47 });
    });

    it('不在得獎名單時拒絕', () => {
      expect(decideScan(snap({ station: ST }), NOW)).toEqual({ kind: 'reject', reason: 'not_winner', rehearsal: false, employee: EMP });
    });

    it('已領過顯示重複並帶出獎項', () => {
      const s = snap({ station: ST, prize: P47, activeScans: [scan({ stationId: 'gift', stationKind: 'gift' })] });
      expect(decideScan(s, NOW)).toMatchObject({ kind: 'dup', prize: P47 });
    });

    it('需先報到比不在得獎名單優先', () => {
      expect(decideScan(snap({ station: PRIZE_ST }), NOW)).toMatchObject({ kind: 'reject', reason: 'need_checkin' });
    });

    it('紀念品關卡就算查得到獎項也不帶出', () => {
      expect(decideScan(snap({ station: { ...GIFT, requireCheckin: false }, prize: P47 }), NOW)).toMatchObject({ kind: 'insert', prize: null });
    });
  });
});

describe('decideScan：現場抽（扭蛋）', () => {
  const DRAW_ST = { ...GIFT, requireCheckin: false, giftMode: 'draw' } as const;
  const draw = (o: Partial<NonNullable<ScanSnapshot['draw']>> = {}) => ({ requested: P47, claimedIn: [], presetWinner: false, names: new Map([[47, '保溫瓶']]), ...o });

  it('輸入的編號存在且沒發出時寫入，帶出獎項', () => {
    expect(decideScan(snap({ station: DRAW_ST, draw: draw() }), NOW)).toEqual({ kind: 'insert', rehearsal: false, employee: EMP, prize: P47 });
  });

  it('沒有這一項、已得過獎、這一項已發出時拒絕，依序檢查', () => {
    expect(decideScan(snap({ station: DRAW_ST, draw: draw({ requested: null, presetWinner: true }) }), NOW)).toMatchObject({ reason: 'no_such_prize' });
    expect(decideScan(snap({ station: DRAW_ST, draw: draw({ presetWinner: true, claimedIn: [false] }) }), NOW)).toMatchObject({ reason: 'already_won' });
    expect(decideScan(snap({ station: DRAW_ST, draw: draw(), activeScans: [scan({ stationId: 'other', stationKind: 'gift', prizeNo: 3 })] }), NOW))
      .toMatchObject({ reason: 'already_won' });
    expect(decideScan(snap({ station: DRAW_ST, draw: draw({ claimedIn: [false] }) }), NOW)).toEqual({ kind: 'reject', reason: 'prize_taken', rehearsal: false, employee: EMP, prize: P47 });
  });

  it('正式與演練分開算：正式已發出的項目在演練時還能抽', () => {
    const d = decideScan(snap({ station: DRAW_ST, draw: draw({ claimedIn: [false] }), event: { ...PRE_START, rehearsal: true } }), NOW);
    expect(d).toMatchObject({ kind: 'insert', rehearsal: true, prize: P47 });
  });

  it('已在這個關卡領過時顯示重複並帶出已領的那一項', () => {
    const d = decideScan(snap({ station: DRAW_ST, draw: draw({ requested: { no: 1, name: 'iPad' } }), activeScans: [scan({ stationId: 'gift', stationKind: 'gift', prizeNo: 47 })] }), NOW);
    expect(d).toMatchObject({ kind: 'dup', prize: P47 });
  });

  it('指定得獎人的關卡：已在其他關卡領過獎的得獎人拒絕', () => {
    const d = decideScan(snap({ station: { ...PRIZE_ST, requireCheckin: false }, prize: P47, activeScans: [scan({ stationId: 'draw', stationKind: 'gift', prizeNo: 3 })] }), NOW);
    expect(d).toMatchObject({ kind: 'reject', reason: 'already_won' });
  });

  it('需先報到時比獎項檢查優先', () => {
    expect(decideScan(snap({ station: { ...DRAW_ST, requireCheckin: true }, draw: draw({ requested: null }) }), NOW)).toMatchObject({ reason: 'need_checkin' });
  });
});

describe('單機版', () => {
  it('Rust 測試用的案例檔是最新的（規則或案例有改時用 npx vitest run tests/p4-scan.test.ts -u 更新）', async () => {
    await expect(`[\n${cases.map(c => JSON.stringify(c)).join(',\n')}\n]\n`).toMatchFileSnapshot('../desktop/tests/decide-scan.json');
  });
});
