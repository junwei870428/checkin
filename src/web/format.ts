const pad = (n: number) => String(n).padStart(2, '0');

export function fmtDT(t: number): string {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtTime(t: number): string {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const fmtHM = (t: number) => fmtTime(t).slice(0, 5);

/** 還沒開始就按「立即結束活動」時，結束時間會早於原訂的開始時間 */
export const fmtEventTime = ({ startAt, endAt }: { startAt: number; endAt: number }) =>
  endAt < startAt ? `原訂 ${fmtDT(startAt)} 開始，${fmtDT(endAt)} 提早結束` : `${fmtDT(startAt)} 到 ${fmtDT(endAt)}`;

export function fmtDate(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function fmtDateTime(t: number): string {
  return `${fmtDate(t)} ${fmtHM(t)}`;
}

export function fmtAgo(t: number, now: number): string {
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return '剛剛';
  if (min < 60) return `${min} 分鐘前`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? `${hours} 小時前` : `${Math.floor(hours / 24)} 天前`;
}

export function toLocalInput(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(s: string): number {
  return new Date(s).getTime();
}
