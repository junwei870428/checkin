//! 概況、分組人數與名單，對應 src/worker/routes/reports.ts

use std::collections::HashMap;

use axum::extract::{Path, Query};
use axum::Json;
use rusqlite::{params_from_iter, Connection};
use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::error::ApiError;
use crate::events::{self, Phase, GIFT_MODE};
use crate::request::Cx;

/// 刷卡與撤銷的人：後台使用者顯示帳號與姓名，報到帳號顯示帳號與使用人
const SCANNED: &str = "COALESCE(su.username, s.by_account) AS by_name, iif(s.by_user_id IS NULL, s.by_holder, s.by_account) AS by_holder_name";
const SCANNED_JOIN: &str = "LEFT JOIN users su ON su.id = s.by_user_id";

#[derive(Serialize)]
struct Station {
    id: String,
    name: String,
    kind: String,
}

fn stations(c: &Connection, event_id: &str) -> rusqlite::Result<Vec<Station>> {
    c.prepare("SELECT id, name, kind FROM stations WHERE event_id = ? ORDER BY sort_order, rowid")?
        .query_map([event_id], |r| Ok(Station { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)? }))?
        .collect()
}

pub async fn summary(cx: Cx, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    if q.get("total").is_some_and(|t| t != "1") {
        return Err(ApiError::bad("參數 total 只能是 1"));
    }
    cx.read(|c| {
        let ev = events::load(c, &id)?;
        let stations = c
            .prepare(&format!(
                "SELECT s.id, s.name, s.kind, s.passed_count, {GIFT_MODE}, s.gift_quantity, (SELECT COUNT(*) FROM prizes p WHERE p.station_id = s.id)
                   FROM stations s WHERE s.event_id = ? ORDER BY s.sort_order, s.rowid"
            ))?
            .query_map([&id], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "kind": r.get::<_, String>(2)?, "passed": r.get::<_, i64>(3)?,
                    "giftMode": r.get::<_, String>(4)?, "giftQuantity": r.get::<_, Option<i64>>(5)?, "prizeCount": r.get::<_, i64>(6)?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut body = json!({ "stations": stations });
        if q.contains_key("total") {
            let e = ev.scope.expected(&id);
            let total: i64 = c.query_row(&format!("SELECT COUNT(*) FROM employees e WHERE {}", e.sql), params_from_iter(e.binds), |r| r.get(0))?;
            body["total"] = total.into();
        }
        if ev.phase(cx.now) == Phase::Rehearsal {
            body["rehearsal"] = c
                .prepare(
                    "SELECT st.id, (SELECT COUNT(*) FROM scans s WHERE s.station_id = st.id AND s.rehearsal = 1 AND s.voided_at IS NULL)
                       FROM stations st WHERE st.event_id = ?",
                )?
                .query_map([&id], |r| Ok((r.get(0)?, r.get::<_, i64>(1)?.into())))?
                .collect::<rusqlite::Result<Map<String, Value>>>()?
                .into();
        }
        Ok(Json(body))
    })
}

#[derive(Serialize)]
struct Dept {
    dept: String,
    expected: i64,
    passed: Vec<i64>,
}

#[derive(Serialize)]
struct Plant {
    plant: String,
    expected: i64,
    passed: Vec<i64>,
    depts: Vec<Dept>,
}

pub async fn breakdown(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.read(|c| {
        let ev = events::load(c, &id)?;
        let stations = stations(c, &id)?;
        let mut passed: HashMap<(String, String), HashMap<String, i64>> = HashMap::new();
        let mut st = c.prepare(
            "SELECT e.plant, e.dept, s.station_id, COUNT(*) FROM scans s JOIN employees e ON e.emp_no = s.emp_no
              WHERE s.event_id = ? AND s.rehearsal = 0 AND s.voided_at IS NULL GROUP BY e.plant, e.dept, s.station_id",
        )?;
        let mut rows = st.query([&id])?;
        while let Some(r) = rows.next()? {
            passed.entry((r.get(0)?, r.get(1)?)).or_default().insert(r.get(2)?, r.get(3)?);
        }
        let ex = ev.scope.expected(&id);
        let mut st = c.prepare(&format!("SELECT e.plant, e.dept, COUNT(*) FROM employees e WHERE {} GROUP BY e.plant, e.dept ORDER BY e.plant, e.dept", ex.sql))?;
        let mut rows = st.query(params_from_iter(ex.binds))?;
        let mut plants: Vec<Plant> = vec![];
        while let Some(r) = rows.next()? {
            let (plant, dept, expected): (String, String, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
            let by_station = passed.remove(&(plant.clone(), dept.clone())).unwrap_or_default();
            let passed: Vec<i64> = stations.iter().map(|s| by_station.get(&s.id).copied().unwrap_or(0)).collect();
            if plants.last().is_none_or(|p| p.plant != plant) {
                plants.push(Plant { plant, expected: 0, passed: vec![0; stations.len()], depts: vec![] });
            }
            if let Some(p) = plants.last_mut() {
                p.expected += expected;
                p.passed.iter_mut().zip(&passed).for_each(|(sum, n)| *sum += n);
                p.depts.push(Dept { dept, expected, passed });
            }
        }
        Ok(Json(json!({ "stations": stations, "plants": plants })))
    })
}

#[derive(Serialize)]
struct Pass {
    id: String,
    at: i64,
    by: String,
    #[serde(rename = "byHolder")]
    by_holder: String,
    #[serde(rename = "byUser")]
    by_user: bool,
    manual: bool,
    prize: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RosterPerson {
    emp_no: String,
    name: String,
    dept: String,
    plant: String,
    adhoc: bool,
    /// 有紀錄但已經不能報到的原因
    former: Option<String>,
    /// 關卡編號對應的通過紀錄
    passes: HashMap<String, Pass>,
}

pub async fn roster(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.read(|c| {
        let ev = events::load(c, &id)?;
        let mut passes: HashMap<String, HashMap<String, Pass>> = HashMap::new();
        let mut st = c.prepare(&format!(
            "SELECT s.emp_no, s.station_id, s.id, s.scanned_at, {SCANNED}, s.by_user_id IS NOT NULL AS by_user, s.manual, s.prize_no
               FROM scans s {SCANNED_JOIN} WHERE s.event_id = ? AND s.rehearsal = 0 AND s.voided_at IS NULL"
        ))?;
        let mut rows = st.query([&id])?;
        while let Some(r) = rows.next()? {
            let pass = Pass {
                id: r.get("id")?,
                at: r.get("scanned_at")?,
                by: r.get("by_name")?,
                by_holder: r.get("by_holder_name")?,
                by_user: r.get("by_user")?,
                manual: r.get("manual")?,
                prize: r.get("prize_no")?,
            };
            passes.entry(r.get("emp_no")?).or_default().insert(r.get("station_id")?, pass);
        }

        let (adhoc, members, expected) = (ev.scope.adhoc_only(&id), ev.scope.members(&id), ev.scope.expected(&id));
        let people = c
            .prepare(&format!(
                "SELECT e.emp_no, e.name, e.dept, e.plant, {} AS adhoc,
                        CASE WHEN {} THEN NULL WHEN e.active = 1 THEN 'out_of_scope' ELSE 'inactive' END AS former
                   FROM employees e WHERE {} ORDER BY e.plant, e.dept, e.emp_no",
                adhoc.sql, members.sql, expected.sql
            ))?
            .query_map(params_from_iter([adhoc.binds, members.binds, expected.binds].concat()), |r| {
                let emp_no: String = r.get("emp_no")?;
                Ok(RosterPerson {
                    name: r.get("name")?,
                    dept: r.get("dept")?,
                    plant: r.get("plant")?,
                    adhoc: r.get("adhoc")?,
                    former: r.get("former")?,
                    passes: passes.remove(&emp_no).unwrap_or_default(),
                    emp_no,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let voids = c
            .prepare(&format!(
                "SELECT e.emp_no, e.name, e.dept, e.plant, s.station_id, s.scanned_at, {SCANNED}, s.voided_at,
                        COALESCE(vu.username, s.voided_by) AS voided_name, iif(s.voided_by_user_id IS NULL, s.voided_by_holder, s.voided_by) AS voided_holder
                   FROM scans s JOIN employees e ON e.emp_no = s.emp_no {SCANNED_JOIN} LEFT JOIN users vu ON vu.id = s.voided_by_user_id
                  WHERE s.event_id = ? AND s.rehearsal = 0 AND s.voided_at IS NOT NULL ORDER BY s.voided_at, s.rowid"
            ))?
            .query_map([&id], |r| {
                Ok(json!({
                    "empNo": r.get::<_, String>("emp_no")?, "name": r.get::<_, String>("name")?, "dept": r.get::<_, String>("dept")?,
                    "plant": r.get::<_, String>("plant")?, "stationId": r.get::<_, String>("station_id")?, "at": r.get::<_, i64>("scanned_at")?,
                    "by": r.get::<_, String>("by_name")?, "byHolder": r.get::<_, String>("by_holder_name")?, "voidedAt": r.get::<_, i64>("voided_at")?,
                    "voidedBy": r.get::<_, Option<String>>("voided_name")?, "voidedByHolder": r.get::<_, Option<String>>("voided_holder")?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({ "stations": stations(c, &id)?, "people": people, "voids": voids })))
    })
}
