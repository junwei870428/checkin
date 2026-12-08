-- 報到帳號綁定的員工工號：填工號產生的帳號，使用人可以掃自己的識別證登入；填姓名的帳號是 NULL
ALTER TABLE staff_accounts ADD COLUMN emp_no TEXT;
CREATE UNIQUE INDEX ux_staff_emp ON staff_accounts(event_id, emp_no) WHERE emp_no IS NOT NULL;
