-- 得獎看板的資料版本：有人領獎、撤銷、改獎項時 +1；看板輪詢時版本沒變就不重查完整清單，省下 D1 讀取量
ALTER TABLE events ADD COLUMN board_rev INTEGER NOT NULL DEFAULT 0;
