-- 看板草稿：存草稿不影響電視，按「發布」才換掉 board_theme；NULL 表示沒有草稿
ALTER TABLE events ADD COLUMN board_draft TEXT;
-- 草稿或發布每存一次加一，兩個人同時改時用來發現對方先存了
ALTER TABLE events ADD COLUMN board_design_rev INTEGER NOT NULL DEFAULT 0;
