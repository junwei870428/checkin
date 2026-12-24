-- 活動資料的保存期限已延長：1 = 從結束後 10 天改成 30 天才刪除，每場活動只能延長一次
ALTER TABLE events ADD COLUMN retention_extended INTEGER NOT NULL DEFAULT 0;
