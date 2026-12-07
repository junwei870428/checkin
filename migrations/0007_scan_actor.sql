-- 後台帳號（管理員、承辦人）掃描與撤銷時記下 users.id：by_account、voided_by 只存當下的名稱，名稱可以改也可能重複，要靠這兩欄才追得到是哪個帳號
-- 報到人員帳號的紀錄這兩欄是 NULL；撤銷時另外把當下的使用人姓名存進 voided_by_holder
ALTER TABLE scans ADD COLUMN by_user_id TEXT;
ALTER TABLE scans ADD COLUMN voided_by_user_id TEXT;
ALTER TABLE scans ADD COLUMN voided_by_holder TEXT NOT NULL DEFAULT '';
