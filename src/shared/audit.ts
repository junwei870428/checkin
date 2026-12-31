export const AUDIT_LABELS = {
  login: '登入',
  user_create: '新增承辦人',
  user_update: '修改帳號資料',
  user_reset_password: '重設密碼',
  password_change: '修改自己的密碼',
  passkey_login: '用通行金鑰登入',
  badge_login: '報到人員用識別證登入',
  passkey_register: '新增通行金鑰',
  passkey_delete: '刪除通行金鑰',
  user_disable: '停用帳號',
  user_enable: '啟用帳號',
  employee_create: '新增員工',
  employee_update: '修改員工資料',
  employee_disable: '停用員工',
  employee_enable: '啟用員工',
  event_create: '建立活動',
  event_update: '修改活動',
  event_owner_change: '更換承辦人',
  event_members: '匯入參加名單',
  event_member_add: '臨時加入人員',
  event_member_remove: '移除臨時加入人員',
  event_rehearsal_on: '開啟演練模式',
  event_rehearsal_off: '關閉演練模式',
  event_badge_login_on: '開放識別證登入',
  event_badge_login_off: '關閉識別證登入',
  event_open_now: '提早開放報到',
  event_close: '結束活動',
  event_extend: '延長已結束的活動',
  event_extend_retention: '延長資料保存',
  event_promote_rehearsal: '演練紀錄轉為正式',
  event_clear_rehearsal: '清除演練紀錄',
  event_delete: '刪除活動',
  prize_update: '修改獎項清單',
  prize_winner_add: '登記得獎人',
  prize_winner_remove: '撤銷得獎登記',
  board_link_reset: '產生得獎看板連結',
  board_theme_update: '修改得獎看板外觀',
  board_image_add: '上傳看板圖片',
  board_image_delete: '刪除看板圖片',
  staff_create: '產生報到帳號',
  staff_reset_pin: '重設 PIN 碼',
  staff_rename: '更換報到帳號使用人',
  staff_disable: '停用報到帳號',
  staff_enable: '啟用報到帳號',
  staff_unlock: '解除報到帳號鎖定',
} as const;

export type AuditAction = keyof typeof AUDIT_LABELS;

export const AUDIT_LIMIT = 300;

export interface AuditLog {
  id: number;
  createdAt: number;
  actor: string;
  action: AuditAction;
  target: string;
}

/** 活動「紀錄」分頁：刷卡、撤銷與後台操作依時間排在一起 */
export interface EventLogEntry {
  /** 'scan:<id>'、'void:<id>'、'op:<id>' */
  id: string;
  at: number;
  kind: 'scan' | 'void' | 'op';
  /** 做這件事的人：後台帳號「名稱（帳號）」，報到帳號「帳號（使用人）」 */
  actor: string;
  rehearsal: boolean;
  /** 這筆刷卡後來被撤銷了；撤銷那一筆另外列出 */
  voided: boolean;
  /** 刷卡與撤銷才有 */
  person: { empNo: string; name: string; dept: string } | null;
  station: string | null;
  prize: { no: number; name: string | null } | null;
  manual: boolean;
  /** 後台操作才有 */
  action: AuditAction | null;
  target: string;
}

/** 每一類最多列出的筆數 */
export const EVENT_LOG_LIMIT = 5000;
