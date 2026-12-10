import { describe, expect, it } from 'vitest';
import { contrast, readable } from '../src/shared/board';
import { changeLayout, defaultZones } from '../src/shared/board-layout';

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

describe('換版型', () => {
  it('保留原本各區的元件，多出來的區塊放預設元件，少掉的捨棄', () => {
    const zones = [{ widgets: [{ type: 'notice' as const, title: '公告', text: '' }], seconds: 20 }, { widgets: [{ type: 'clock' as const }], seconds: 15 }];
    expect(changeLayout(zones, 'mainSide')).toEqual([...zones, { widgets: [{ type: 'stats' }], seconds: 15 }]);
    expect(changeLayout(zones, 'single')).toEqual([zones[0]]);
  });

  it('預設元件：大字報、清單、統計；單區只放大字報', () => {
    expect(defaultZones('three').map(z => z.widgets[0]!.type)).toEqual(['hero', 'list', 'stats']);
    expect(defaultZones('single').map(z => z.widgets[0]!.type)).toEqual(['hero']);
  });
});
