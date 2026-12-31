//! 活動的參加範圍，對應 src/worker/scope.ts

use rusqlite::types::Value;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::employees::Person;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Scope {
    All,
    Plants { plants: Vec<String> },
    Depts { depts: Vec<(String, String)> },
    List,
}

/// 一段 SQL 條件與它的參數；員工表的別名固定是 e
pub struct SqlPart {
    pub sql: String,
    pub binds: Vec<Value>,
}

const ADHOC: &str = "EXISTS (SELECT 1 FROM event_adhoc_members a WHERE a.event_id = ? AND a.emp_no = e.emp_no)";

impl Scope {
    /// 資料庫存成 scope_type 與 JSON 的 scope_values 兩欄
    pub fn parse(kind: &str, values: &str) -> Option<Scope> {
        match kind {
            "all" => Some(Scope::All),
            "list" => Some(Scope::List),
            "plants" => serde_json::from_str(values).ok().map(|plants| Scope::Plants { plants }),
            "depts" => serde_json::from_str(values).ok().map(|depts| Scope::Depts { depts }),
            _ => None,
        }
    }

    /// 存進 scope_type 與 scope_values 兩欄的內容
    pub fn columns(&self) -> (&'static str, String) {
        match self {
            Scope::All => ("all", "[]".to_owned()),
            Scope::List => ("list", "[]".to_owned()),
            Scope::Plants { plants } => ("plants", json!(plants).to_string()),
            Scope::Depts { depts } => ("depts", json!(depts).to_string()),
        }
    }

    /// 不算臨時加入的人；全公司沒有條件，回傳 None
    fn rule(&self, event_id: &str) -> Option<SqlPart> {
        let (sql, bind) = match self {
            Scope::All => return None,
            Scope::Plants { plants } => ("e.plant IN (SELECT value FROM json_each(?))", json!(plants).to_string()),
            Scope::Depts { depts } => (
                "EXISTS (SELECT 1 FROM json_each(?) d WHERE json_extract(d.value, '$[0]') = e.plant AND json_extract(d.value, '$[1]') = e.dept)",
                json!(depts).to_string(),
            ),
            Scope::List => ("EXISTS (SELECT 1 FROM event_members m WHERE m.event_id = ? AND m.emp_no = e.emp_no)", event_id.to_owned()),
        };
        Some(SqlPart { sql: sql.to_owned(), binds: vec![bind.into()] })
    }

    /// 可以報到的人：範圍內與臨時加入的在職員工
    pub fn members(&self, event_id: &str) -> SqlPart {
        match self.rule(event_id) {
            None => SqlPart { sql: "(e.active = 1)".to_owned(), binds: vec![] },
            Some(rule) => SqlPart {
                sql: format!("(e.active = 1 AND ({} OR {ADHOC}))", rule.sql),
                binds: [rule.binds, vec![event_id.to_owned().into()]].concat(),
            },
        }
    }

    /// 應到的人：可以報到的人，加上有未撤銷正式紀錄的人（之後停用或移出範圍也算）
    pub fn expected(&self, event_id: &str) -> SqlPart {
        let m = self.members(event_id);
        SqlPart {
            sql: format!("({} OR e.emp_no IN (SELECT s.emp_no FROM scans s WHERE s.event_id = ? AND s.rehearsal = 0 AND s.voided_at IS NULL))", m.sql),
            binds: [m.binds, vec![event_id.to_owned().into()]].concat(),
        }
    }

    /// 這位在職員工在不在範圍內，跟 members 的條件相同
    pub fn allows(&self, p: &Person, is_member: bool, is_adhoc: bool) -> bool {
        match self {
            Scope::All => true,
            Scope::Plants { plants } => is_adhoc || plants.contains(&p.plant),
            Scope::Depts { depts } => is_adhoc || depts.iter().any(|(plant, dept)| *plant == p.plant && *dept == p.dept),
            Scope::List => is_adhoc || is_member,
        }
    }

    /// 只因為臨時加入才在名單裡的人
    pub fn adhoc_only(&self, event_id: &str) -> SqlPart {
        match self.rule(event_id) {
            None => SqlPart { sql: "0".to_owned(), binds: vec![] },
            Some(rule) => SqlPart {
                sql: format!("({ADHOC} AND NOT {})", rule.sql),
                binds: [vec![event_id.to_owned().into()], rule.binds].concat(),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params_from_iter, Connection};

    /// 資料與預期結果跟 tests/scope.test.ts 相同
    fn setup() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        crate::db::migrate(&mut c).unwrap();
        c.execute_batch(
            "INSERT INTO users (id, username, name, role, pwd_salt, pwd_hash, created_at) VALUES ('u', 'u', 'u', 'admin', '', '', 0);
             INSERT INTO events (id, name, code, owner_id, start_at, end_at, scope_type, created_at) VALUES ('ev', '活動', 'EV', 'u', 0, 1, 'all', 0);
             INSERT INTO employees (emp_no, name, dept, plant, active, updated_at) VALUES
               ('001', '甲', '資訊室', '台中廠', 1, 0), ('002', '乙', '人資室', '台中廠', 1, 0), ('003', '丙', '資訊室', '高雄廠', 1, 0),
               ('004', '丁', '資訊室', '台中廠', 0, 0), ('005', '戊', '業務部', '台北廠', 1, 0);
             INSERT INTO event_members (event_id, emp_no) VALUES ('ev', '001'), ('ev', '004');
             INSERT INTO event_adhoc_members (event_id, emp_no) VALUES ('ev', '002'), ('ev', '004'), ('ev', '005');",
        )
        .unwrap();
        c
    }

    fn select(c: &Connection, parts: Vec<SqlPart>) -> Vec<String> {
        let sql = parts.iter().map(|p| p.sql.as_str()).collect::<Vec<_>>().join(" AND ");
        let mut st = c.prepare(&format!("SELECT emp_no FROM employees e WHERE {sql} ORDER BY emp_no")).unwrap();
        let rows = st.query_map(params_from_iter(parts.into_iter().flat_map(|p| p.binds)), |r| r.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    }

    #[test]
    fn 四種範圍篩出的人與臨時加入的人() {
        let c = setup();
        let cases: [(&str, &str, &[&str], &[&str]); 5] = [
            ("all", "[]", &["001", "002", "003", "005"], &[]),
            ("plants", r#"["台中廠"]"#, &["001", "002", "005"], &["005"]),
            ("plants", "[]", &["002", "005"], &["002", "005"]),
            ("depts", r#"[["高雄廠","資訊室"],["台中廠","人資室"]]"#, &["002", "003", "005"], &["005"]),
            ("list", "[]", &["001", "002", "005"], &["002", "005"]),
        ];
        for (kind, values, members, adhoc) in cases {
            let scope = Scope::parse(kind, values).unwrap();
            assert_eq!(select(&c, vec![scope.members("ev")]), members, "{kind} {values}");
            assert_eq!(select(&c, vec![scope.members("ev"), scope.adhoc_only("ev")]), adhoc, "{kind} {values}");
        }
    }

    #[test]
    fn 資料庫存的範圍不對時不當成全公司() {
        assert_eq!(Scope::parse("plants", "{}"), None);
        assert_eq!(Scope::parse("depts", r#"[["台中廠"]]"#), None);
        assert_eq!(Scope::parse("nope", "[]"), None);
    }
}
