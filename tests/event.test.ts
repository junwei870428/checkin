import { describe, expect, it } from 'vitest';
import { endingSoon, eventPhase } from '../src/shared/event';

const START = 1_764_000_000_000;
const END = START + 3 * 3600_000;
const ev = (rehearsal: boolean) => ({ startAt: START, endAt: END, rehearsal });

describe('eventPhase', () => {
  it('開始前未開演練是尚未開始，開了演練是演練中', () => {
    expect(eventPhase(ev(false), START - 1)).toBe('not_started');
    expect(eventPhase(ev(true), START - 1)).toBe('rehearsal');
  });

  it('開始時間一到就是進行中，演練模式自動失效', () => {
    expect(eventPhase(ev(false), START)).toBe('live');
    expect(eventPhase(ev(true), START)).toBe('live');
    expect(eventPhase(ev(true), END - 1)).toBe('live');
  });

  it('結束時間一到就是已結束，不論演練模式', () => {
    expect(eventPhase(ev(false), END)).toBe('ended');
    expect(eventPhase(ev(true), END)).toBe('ended');
  });

  it('立即結束後結束時間早於開始時間，仍是已結束', () => {
    expect(eventPhase({ startAt: START, endAt: START - 60_000, rehearsal: true }, START - 1)).toBe('ended');
  });
});

describe('endingSoon', () => {
  it('結束前 15 分鐘開始提醒，結束時間一到就不再提醒', () => {
    expect(endingSoon(ev(false), END - 15 * 60_000 - 1)).toBe(false);
    expect(endingSoon(ev(false), END - 15 * 60_000)).toBe(true);
    expect(endingSoon(ev(false), END - 1)).toBe(true);
    expect(endingSoon(ev(false), END)).toBe(false);
  });

  it('活動還沒開始就不提醒，即使整場不到 15 分鐘', () => {
    const short = { startAt: START, endAt: START + 10 * 60_000, rehearsal: true };
    expect(endingSoon(short, START - 1)).toBe(false);
    expect(endingSoon(short, START)).toBe(true);
  });
});
