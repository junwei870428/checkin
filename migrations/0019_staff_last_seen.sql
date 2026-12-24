-- 報到帳號最後一次連線的時間、當時的關卡、那台裝置還沒上傳的筆數；從來沒登入過的帳號 last_seen_at 是 NULL
ALTER TABLE staff_accounts ADD COLUMN last_seen_at INTEGER;
ALTER TABLE staff_accounts ADD COLUMN last_seen_station_id TEXT;
ALTER TABLE staff_accounts ADD COLUMN last_seen_pending INTEGER NOT NULL DEFAULT 0;
