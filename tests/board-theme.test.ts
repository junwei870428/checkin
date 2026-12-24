import { describe, expect, it } from 'vitest';
import { contrast, readable } from '../src/shared/board';

describe('看板文字色自動調整', () => {
  it('對比夠時沿用原本的顏色', () => {
    expect(readable('#FFFFFF', '#C8102E')).toBe('#FFFFFF');
    expect(readable('#4A2318', '#FFF4E3')).toBe('#4A2318');
  });

  it('看不清楚時改用深色或白色裡比較清楚的那個', () => {
    expect(readable('#FFFFFF', '#FFE08A')).toBe('#2A1A14');
    expect(readable('#4A2318', '#5C0A0F')).toBe('#FFFFFF');
    expect(readable('#777777', '#808080')).toBe('#2A1A14');
    expect(contrast('#2A1A14', '#808080')).toBeGreaterThan(contrast('#FFFFFF', '#808080'));
  });
});
