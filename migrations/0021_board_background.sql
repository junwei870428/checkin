-- 看板圖片分成輪播圖（slide，最多 12 張、每張 200KB）與背景圖（bg，最多 3 張、每張 600KB），名額分開算
ALTER TABLE board_images ADD COLUMN kind TEXT NOT NULL DEFAULT 'slide';
