-- 這場活動能不能掃識別證登入：關閉後報到帳號只能用帳號加 PIN 碼或帳號單上的 QR code 登入
ALTER TABLE events ADD COLUMN badge_login INTEGER NOT NULL DEFAULT 1;

-- 識別證登入的失敗次數，依來源 IP 計算；過了 expires_at 就重新算，每小時排程會清掉過期的列
CREATE TABLE badge_login_fails (
  source     TEXT PRIMARY KEY,
  fails      INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_badge_login_fails_expires ON badge_login_fails(expires_at);

-- 識別證登入用工號找報到帳號；ux_staff_emp 開頭是活動編號，只給工號時要掃過整個索引
CREATE INDEX idx_staff_emp_no ON staff_accounts(emp_no) WHERE emp_no IS NOT NULL;
