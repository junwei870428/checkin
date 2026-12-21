-- 操作紀錄記下是哪場活動，活動的「紀錄」分頁才能只列這場的操作
ALTER TABLE audit_logs ADD COLUMN event_id TEXT;
CREATE INDEX idx_audit_event ON audit_logs(event_id, id);

-- 舊紀錄沒有活動編號，用對象文字補上：活動類的對象開頭是「名稱（代碼）」，報到帳號類是帳號本身
UPDATE audit_logs SET event_id = (
  SELECT e.id FROM events e
   WHERE substr(audit_logs.target, 1, length(e.name || '（' || e.code || '）')) = e.name || '（' || e.code || '）'
   ORDER BY length(e.name) DESC LIMIT 1
) WHERE action LIKE 'event\_%' ESCAPE '\' OR action LIKE 'prize\_%' ESCAPE '\' OR action LIKE 'board\_%' ESCAPE '\'
     OR action IN ('staff_create', 'badge_login');

UPDATE audit_logs SET event_id = (
  SELECT s.event_id FROM staff_accounts s
   WHERE s.account = audit_logs.target OR substr(audit_logs.target, 1, length(s.account) + 1) = s.account || '：'
) WHERE event_id IS NULL AND action IN ('staff_reset_pin', 'staff_rename', 'staff_disable', 'staff_enable', 'staff_unlock');
