-- 臨時加入的人員：承辦人在活動頁用工號個別加入的人，和 Excel 匯入的名單（event_members）分開存
-- 參加範圍是指定廠別、指定部門或匯入名單時，這張表裡的在職員工也算參加者；範圍類型改變時整批清掉
CREATE TABLE event_adhoc_members (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  emp_no   TEXT NOT NULL,
  PRIMARY KEY (event_id, emp_no)
);
