export interface StaffCredentials {
  account: string;
  pin: string;
}

const STAFF_HASH = /^#staff=(.+)\.(\d{6})$/;

export function staffLoginUrl(origin: string, { account, pin }: StaffCredentials) {
  return `${origin}/login#staff=${encodeURIComponent(account)}.${pin}`;
}

export function parseStaffQr(text: string): StaffCredentials | null {
  const t = text.trim();
  const i = t.indexOf('#');
  return i < 0 ? null : parseStaffHash(t.slice(i));
}

export function parseStaffHash(hash: string): StaffCredentials | null {
  const m = STAFF_HASH.exec(hash);
  if (!m) return null;
  try {
    const account = decodeURIComponent(m[1]).trim();
    return account ? { account, pin: m[2] } : null;
  } catch {
    return null;
  }
}
