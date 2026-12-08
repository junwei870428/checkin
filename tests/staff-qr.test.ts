import { describe, expect, it } from 'vitest';
import { parseStaffHash, parseStaffQr, staffLoginUrl } from '../src/web/staffQr';

describe('parseStaffHash', () => {
  it('reads account and PIN from the login fragment', () => {
    expect(parseStaffHash('#staff=XMAS-01.123456')).toEqual({ account: 'XMAS-01', pin: '123456' });
  });

  it('decodes a URL-encoded account', () => {
    expect(parseStaffHash('#staff=%E6%98%A5%E9%85%92%2001.000123')).toEqual({ account: '春酒 01', pin: '000123' });
  });

  it('keeps dots inside the account and splits on the last one', () => {
    expect(parseStaffHash('#staff=A.B.654321')).toEqual({ account: 'A.B', pin: '654321' });
  });

  it.each([
    ['', 'no fragment'],
    ['#staff=', 'empty value'],
    ['#staff=XMAS-01', 'missing PIN'],
    ['#staff=.123456', 'missing account'],
    ['#staff=%20.123456', 'blank account'],
    ['#staff=XMAS-01.12345', 'short PIN'],
    ['#staff=XMAS-01.1234567', 'long PIN'],
    ['#staff=XMAS-01.12345a', 'non-digit PIN'],
    ['#staff=XMAS-01.123456&x=1', 'trailing characters'],
    ['#staff=XMAS-01.123456/', 'trailing slash'],
    ['#user=XMAS-01.123456', 'other key'],
    ['#staff=%E0%A4%A.123456', 'malformed percent-encoding'],
  ])('rejects %j (%s)', hash => {
    expect(parseStaffHash(hash)).toBeNull();
  });
});

describe('staffLoginUrl', () => {
  it('builds a login URL whose fragment parses back to the same credentials', () => {
    const creds = { account: '春酒 #1', pin: '012345' };
    const url = new URL(staffLoginUrl('https://checkin.example', creds));
    expect(url.origin + url.pathname).toBe('https://checkin.example/login');
    expect(url.search).toBe('');
    expect(parseStaffHash(url.hash)).toEqual(creds);
  });

  it('matches the plain format for ordinary accounts', () => {
    expect(staffLoginUrl('https://checkin.example', { account: 'XMAS-01', pin: '123456' })).toBe('https://checkin.example/login#staff=XMAS-01.123456');
  });
});

describe('parseStaffQr', () => {
  it('reads the credentials from a scanned login URL', () => {
    expect(parseStaffQr(staffLoginUrl('https://checkin.junwei.me', { account: 'XMAS-01', pin: '123456' }))).toEqual({ account: 'XMAS-01', pin: '123456' });
  });

  it.each(['001023', 'https://checkin.junwei.me/login', '  '])('rejects %j', text => {
    expect(parseStaffQr(text)).toBeNull();
  });
});
