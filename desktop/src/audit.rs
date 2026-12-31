//! 操作紀錄，對應 src/worker/routes/audit.ts

use axum::extract::Path;
use axum::Json;
use serde_json::{json, Value};

use crate::error::ApiError;
use crate::events;
use crate::request::Cx;

const LIMIT: i64 = 300;
/// 活動紀錄每一類最多列出的筆數
const EVENT_LIMIT: i64 = 5000;

pub async fn list(cx: Cx) -> Result<Json<Vec<Value>>, ApiError> {
    cx.read(|c| {
        let logs = c
            .prepare(
                "SELECT a.id, a.created_at, COALESCE(u.name, s.holder) AS name, COALESCE(u.username, s.account) AS username, a.action, a.target
                   FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN staff_accounts s ON s.id = a.actor_id
                  ORDER BY a.id DESC LIMIT ?",
            )?
            .query_map([LIMIT], |r| {
                let actor = match r.get::<_, Option<String>>("username")? {
                    Some(username) => format!("{}（{username}）", r.get::<_, String>("name")?),
                    None => "（已不存在的帳號）".to_owned(),
                };
                Ok(json!({
                    "id": r.get::<_, i64>("id")?, "createdAt": r.get::<_, i64>("created_at")?, "actor": actor,
                    "action": r.get::<_, String>("action")?, "target": r.get::<_, String>("target")?,
                }))
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Json(logs))
    })
}

/// 刷卡（kind = scan）或撤銷（kind = void）的紀錄。後台帳號寫成「名稱（帳號）」，報到帳號寫成「帳號（使用人）」
fn scan_sql(at: &str, user: &str, account: &str, holder: &str) -> String {
    format!(
        "SELECT s.id, {at} AS at, s.voided_at IS NOT NULL AS voided, s.rehearsal, s.manual, s.emp_no, COALESCE(e.name, '') AS name, COALESCE(e.dept, '') AS dept,
                st.name AS station, s.prize_no, p.name AS prize_name,
                iif({user} IS NOT NULL, COALESCE(u.name || '（' || u.username || '）', {account}),
                    {account} || iif(COALESCE({holder}, '') <> '', '（' || {holder} || '）', '')) AS actor
           FROM scans s JOIN stations st ON st.id = s.station_id
           LEFT JOIN employees e ON e.emp_no = s.emp_no
           LEFT JOIN prizes p ON p.station_id = s.station_id AND p.no = s.prize_no
           LEFT JOIN users u ON u.id = {user}
          WHERE s.event_id = ? AND {at} IS NOT NULL ORDER BY {at} DESC LIMIT ?"
    )
}

pub async fn event_logs(cx: Cx, Path(id): Path<String>) -> Result<Json<Vec<Value>>, ApiError> {
    cx.read(|c| {
        events::load(c, &id)?;
        let mut out: Vec<(i64, Value)> = vec![];
        for (kind, sql) in [
            ("scan", scan_sql("s.scanned_at", "s.by_user_id", "s.by_account", "s.by_holder")),
            ("void", scan_sql("s.voided_at", "s.voided_by_user_id", "s.voided_by", "s.voided_by_holder")),
        ] {
            let mut st = c.prepare(&sql)?;
            let mut rows = st.query((&id, EVENT_LIMIT))?;
            while let Some(r) = rows.next()? {
                let at: i64 = r.get("at")?;
                let prize = r.get::<_, Option<i64>>("prize_no")?.map(|no| Ok::<_, rusqlite::Error>(json!({ "no": no, "name": r.get::<_, Option<String>>("prize_name")? }))).transpose()?;
                out.push((at, json!({
                    "id": format!("{kind}:{}", r.get::<_, String>("id")?), "at": at, "kind": kind, "actor": r.get::<_, String>("actor")?,
                    "rehearsal": r.get::<_, bool>("rehearsal")?, "voided": r.get::<_, bool>("voided")?,
                    "person": { "empNo": r.get::<_, String>("emp_no")?, "name": r.get::<_, String>("name")?, "dept": r.get::<_, String>("dept")? },
                    "station": r.get::<_, String>("station")?, "prize": prize, "manual": r.get::<_, bool>("manual")?, "action": null, "target": "",
                })));
            }
        }
        let mut st = c.prepare(
            "SELECT a.id, a.created_at, a.action, a.target,
                    COALESCE(u.name || '（' || u.username || '）', s.account || iif(COALESCE(s.holder, '') <> '', '（' || s.holder || '）', ''), '（已不存在的帳號）') AS actor
               FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN staff_accounts s ON s.id = a.actor_id
              WHERE a.event_id = ? ORDER BY a.id DESC LIMIT ?",
        )?;
        let mut rows = st.query((&id, EVENT_LIMIT))?;
        while let Some(r) = rows.next()? {
            let at: i64 = r.get("created_at")?;
            out.push((at, json!({
                "id": format!("op:{}", r.get::<_, i64>("id")?), "at": at, "kind": "op", "actor": r.get::<_, String>("actor")?,
                "rehearsal": false, "voided": false, "person": null, "station": null, "prize": null, "manual": false,
                "action": r.get::<_, String>("action")?, "target": r.get::<_, String>("target")?,
            })));
        }
        out.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        Ok(Json(out.into_iter().map(|(_, v)| v).collect()))
    })
}
