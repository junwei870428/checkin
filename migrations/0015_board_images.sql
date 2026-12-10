-- 得獎看板圖片輪播用的圖片（贊助商、活動主視覺），base64 存放；每場活動最多 12 張、每張 200KB 內
CREATE TABLE board_images (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  mime TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX ix_board_images_event ON board_images(event_id, created_at);
