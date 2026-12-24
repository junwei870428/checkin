-- 已通過人數改成只看未撤銷的正式紀錄，不再扣掉之後停用或移出範圍的人；把用舊規則算出來的人數校正一次
UPDATE stations SET passed_count = (
  SELECT COUNT(*) FROM scans s WHERE s.station_id = stations.id AND s.rehearsal = 0 AND s.voided_at IS NULL
);
