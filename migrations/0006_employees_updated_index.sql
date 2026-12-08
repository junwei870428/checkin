-- 報到畫面每 30 秒用 MAX(updated_at) 判斷員工資料有沒有變動、要不要重新下載名單；有這個索引才不用每次掃過整張員工表
CREATE INDEX idx_employees_updated ON employees(updated_at);
