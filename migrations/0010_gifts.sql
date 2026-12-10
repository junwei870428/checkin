-- 禮品關卡分兩種：紀念品（每人一份，可設定數量上限）與獎項（每一項指定一位得獎人）
ALTER TABLE stations ADD COLUMN gift_mode TEXT NOT NULL DEFAULT 'souvenir' CHECK (gift_mode IN ('souvenir','prize'));
ALTER TABLE stations ADD COLUMN gift_quantity INTEGER;  -- 紀念品數量上限，NULL 表示不限

CREATE TABLE prizes (
  station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  event_id   TEXT NOT NULL,
  no         INTEGER NOT NULL,
  name       TEXT NOT NULL,
  winner     TEXT,             -- 得獎人工號；還沒抽出時為 NULL
  PRIMARY KEY (station_id, no)
);
-- 一人在同一場活動最多得一項
CREATE UNIQUE INDEX ux_prizes_winner ON prizes(event_id, winner) WHERE winner IS NOT NULL;

-- 領獎紀錄記下是第幾項
ALTER TABLE scans ADD COLUMN prize_no INTEGER;
