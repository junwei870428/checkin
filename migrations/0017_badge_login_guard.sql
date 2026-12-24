-- 這場活動能不能掃識別證登入：關閉後報到帳號只能用帳號加 PIN 碼或帳號單上的 QR code 登入
ALTER TABLE events ADD COLUMN badge_login INTEGER NOT NULL DEFAULT 1;
