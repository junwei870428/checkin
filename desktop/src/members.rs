//! 參加名單與範圍選項，對應 src/worker/routes/events.ts 的 members 與 scope-options

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::Json;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use crate::employees::Person;
use crate::error::ApiError;
use crate::events::{self, Event};
use crate::request::{js_len, Body, Cx};
use crate::scope::Scope;

const MAX_MEMBERS: usize = 5000;
const EMP_NO_MAX: usize = 64;

fn parse_emp_nos(v: &Value) -> Result<Vec<String>, ApiError> {
    let too_many = || ApiError::bad(format!("名單最多 {MAX_MEMBERS} 人"));
    let raw = v.as_array().filter(|a| a.len() <= MAX_MEMBERS * 2).ok_or_else(too_many)?;
    let mut seen = HashSet::new();
    let mut out = vec![];
    for x in raw {
        let s = x.as_str().map(str::trim).filter(|s| js_len(s) <= EMP_NO_MAX).ok_or_else(|| ApiError::bad("工號格式錯誤"))?;
        if !s.is_empty() && seen.insert(s) {
            out.push(s.to_owned());
        }
    }
    if out.len() > MAX_MEMBERS {
        return Err(too_many());
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct MembersPreview {
    total: usize,
    added: usize,
    removed: usize,
    same: usize,
    /// 預覽當下的名單內容，確認取代時原樣帶回
    snapshot: String,
    unknown: Vec<String>,
    inactive: Vec<String>,
}

fn preview_members(c: &Connection, event_id: &str, emp_nos: &[String]) -> Result<MembersPreview, ApiError> {
    let list = json!(emp_nos).to_string();
    let (current, same, snapshot): (usize, usize, String) = c.query_row(
        "SELECT COUNT(*), COALESCE(SUM(emp_no IN (SELECT value FROM json_each(?))), 0), json_group_array(emp_no)
           FROM (SELECT emp_no FROM event_members WHERE event_id = ? ORDER BY emp_no)",
        (&list, event_id),
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let issues = c
        .prepare("SELECT j.value, e.active FROM json_each(?) j LEFT JOIN employees e ON e.emp_no = j.value WHERE e.active IS NOT 1 ORDER BY j.value")?
        .query_map([&list], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(String, Option<i64>)>>>()?;
    let (unknown, inactive): (Vec<_>, Vec<_>) = issues.into_iter().partition(|x| x.1.is_none());
    let names = |v: Vec<(String, Option<i64>)>| v.into_iter().map(|x| x.0).collect();
    Ok(MembersPreview {
        total: emp_nos.len(),
        added: emp_nos.len() - same,
        removed: current - same,
        same,
        snapshot,
        unknown: names(unknown),
        inactive: names(inactive),
    })
}

pub async fn preview(cx: Cx, Path(id): Path<String>, Body(b): Body) -> Result<Json<MembersPreview>, ApiError> {
    cx.read(|c| {
        let ev = events::load(c, &id)?;
        Ok(Json(preview_members(c, &ev.id, &parse_emp_nos(&b["empNos"])?)?))
    })
}

pub async fn replace(cx: Cx, Path(id): Path<String>, Body(b): Body) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        let emp_nos = parse_emp_nos(&b["empNos"])?;
        let p = preview_members(c, &id, &emp_nos)?;
        // 名單已經跟檔案相同時不比對：上一次確認其實有寫入、只是回應沒送到，再按一次要算成功
        if (p.added > 0 || p.removed > 0) && b["snapshot"].as_str().is_some_and(|s| s != p.snapshot) {
            return Err(ApiError::conflict("stale", "參加名單在預覽之後被改過，這次沒有取代。請重新選檔確認"));
        }
        c.execute("DELETE FROM event_members WHERE event_id = ?", [&id])?;
        c.execute("INSERT INTO event_members (event_id, emp_no) SELECT ?, value FROM json_each(?)", (&id, json!(emp_nos).to_string()))?;
        cx.audit(c, "event_members", &format!("{}：{} 人", ev.label(), emp_nos.len()), Some(&id))?;
        let active = p.total - p.unknown.len() - p.inactive.len();
        Ok(Json(json!({ "count": p.total, "unknown": p.unknown, "inactive": p.inactive, "active": active })))
    })
}

fn find_addable(c: &Connection, ev: &Event, input: &str) -> Result<Person, ApiError> {
    let emp_no = input.trim();
    if emp_no.is_empty() || js_len(emp_no) > EMP_NO_MAX {
        return Err(ApiError::bad("請輸入工號"));
    }
    if ev.scope == Scope::All {
        return Err(ApiError::bad("參加範圍是全公司在職員工，不需要臨時加入人員"));
    }
    let s = ev.scope.members(&ev.id);
    let (p, active, in_scope) = c
        .query_row(
            &format!("SELECT e.*, {} AS in_scope FROM employees e WHERE e.emp_no = ?", s.sql),
            params_from_iter([s.binds, vec![emp_no.to_owned().into()]].concat()),
            |r| Ok((Person::from_row(r)?, r.get::<_, bool>("active")?, r.get::<_, bool>("in_scope")?)),
        )
        .optional()?
        .ok_or_else(|| {
            let message = format!("員工資料裡沒有工號 {emp_no}。請先到「員工資料」新增這位員工，再回來加入");
            ApiError::new(StatusCode::NOT_FOUND, "employee_not_found", message)
        })?;
    if !active {
        let message = format!("{}已停用。請先到「員工資料」啟用這位員工，再回來加入", p.label());
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "employee_inactive", message));
    }
    if in_scope {
        return Err(ApiError::conflict("already_in_scope", format!("{}已經在這場活動的參加名單內，不需要再加入", p.label())));
    }
    Ok(p)
}

pub async fn lookup(cx: Cx, Path(id): Path<String>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Person>, ApiError> {
    cx.read(|c| Ok(Json(find_addable(c, &events::load(c, &id)?, q.get("empNo").map_or("", String::as_str))?)))
}

pub async fn add(cx: Cx, Path(id): Path<String>, Body(b): Body) -> Result<(StatusCode, Json<Person>), ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        let p = find_addable(c, &ev, b["empNo"].as_str().unwrap_or(""))?;
        c.execute("INSERT INTO event_adhoc_members (event_id, emp_no) VALUES (?, ?) ON CONFLICT DO NOTHING", (&id, &p.emp_no))?;
        events::bump_version(c, &id)?;
        cx.audit(c, "event_member_add", &format!("{}：{}", ev.label(), p.label()), Some(&id))?;
        Ok((StatusCode::CREATED, Json(p)))
    })
}

pub async fn remove(cx: Cx, Path((id, emp_no)): Path<(String, String)>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        if c.execute("DELETE FROM event_adhoc_members WHERE event_id = ? AND emp_no = ?", (&id, &emp_no))? == 0 {
            return Err(ApiError::not_found("這位人員不是臨時加入的"));
        }
        events::bump_version(c, &id)?;
        let name: Option<String> = c.query_row("SELECT name FROM employees WHERE emp_no = ?", [&emp_no], |r| r.get(0)).optional()?;
        cx.audit(c, "event_member_remove", &format!("{}：{}（{emp_no}）", ev.label(), name.unwrap_or_default()), Some(&id))?;
        Ok(Json(json!({ "ok": true })))
    })
}

pub async fn scope_options(cx: Cx, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    cx.read(|c| {
        let groups = c
            .prepare("SELECT plant, dept, COUNT(*) FROM employees WHERE active = 1 GROUP BY plant, dept ORDER BY plant, dept")?
            .query_map([], |r| Ok(json!({ "plant": r.get::<_, String>(0)?, "dept": r.get::<_, String>(1)?, "count": r.get::<_, i64>(2)? })))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let Some(id) = q.get("eventId").filter(|id| !id.is_empty()) else { return Ok(Json(json!({ "groups": groups }))) };
        events::load(c, id)?;
        let active: i64 = c.query_row(
            "SELECT COUNT(*) FROM event_members m JOIN employees e ON e.emp_no = m.emp_no WHERE m.event_id = ? AND e.active = 1",
            [id],
            |r| r.get(0),
        )?;
        Ok(Json(json!({ "groups": groups, "listActive": active })))
    })
}
