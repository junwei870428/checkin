-- 活動設定的版本號：每次修改活動設定就 +1；儲存時要帶上當初讀到的版本，對不上就拒絕，舊分頁才不會蓋掉別人的修改
ALTER TABLE events ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
