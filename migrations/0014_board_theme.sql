-- 得獎看板的外觀設定（主題、標題、顏色、Logo、版面），JSON 格式；NULL 表示用預設的耶誕主題
ALTER TABLE events ADD COLUMN board_theme TEXT;
