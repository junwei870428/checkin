/** 得獎看板上的一個獎項；還沒抽出時得獎人與時間是 null */
export interface BoardPrize {
  no: number;
  name: string;
  winnerName: string | null;
  winnerDept: string | null;
  at: number | null;
}

export interface BoardStation {
  id: string;
  name: string;
  prizes: BoardPrize[];
}

export interface BoardData {
  event: { name: string };
  /** 演練期間顯示演練紀錄，畫面上標示「演練」 */
  rehearsal: boolean;
  stations: BoardStation[];
}

export interface BoardLink {
  token: string | null;
}

/** 看板連結上的隨機碼 */
export const BOARD_TOKEN = /^[A-Za-z0-9_-]{32}$/;
export const BOARD_POLL_MS = 3000;
