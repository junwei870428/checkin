-- 得獎看板：電視用的唯讀連結，帶這組隨機碼不用登入就能看得獎名單；重新產生時舊連結失效
ALTER TABLE events ADD COLUMN board_token TEXT;
CREATE UNIQUE INDEX ux_events_board_token ON events(board_token) WHERE board_token IS NOT NULL;
