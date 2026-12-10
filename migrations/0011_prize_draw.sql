-- 獎項關卡可以改成現場抽（扭蛋）：得獎人不事先指定，刷卡時由報到人員輸入抽到的編號
ALTER TABLE stations ADD COLUMN prize_draw INTEGER NOT NULL DEFAULT 0;

-- 同一個獎項只能發一次、一人最多得一項（正式與演練分開算，撤銷後釋出）
CREATE UNIQUE INDEX ux_scans_prize ON scans(station_id, prize_no, rehearsal) WHERE prize_no IS NOT NULL AND voided_at IS NULL;
CREATE UNIQUE INDEX ux_scans_prize_winner ON scans(event_id, emp_no, rehearsal) WHERE prize_no IS NOT NULL AND voided_at IS NULL;
