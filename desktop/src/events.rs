//! 活動，對應 src/worker/routes/events.ts

use axum::extract::Path;
use axum::Json;
use rusqlite::types::Type;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::Serialize;

use crate::db::Db;
use crate::error::ApiError;
use crate::scope::Scope;

const DAY_MS: i64 = 86_400_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: String,
    pub name: String,
    pub code: String,
    pub owner_id: String,
    pub start_at: i64,
    pub end_at: i64,
    pub rehearsal: bool,
    pub badge_login: bool,
    pub scope: Scope,
    pub version: i64,
    pub retention_extended: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Station {
    id: String,
    name: String,
    kind: String,
    require_checkin: bool,
    gift_mode: String,
    gift_quantity: Option<i64>,
    prize_count: i64,
    sort_order: i64,
    passed_count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventDetail {
    #[serde(flatten)]
    event: Event,
    owner_name: String,
    member_count: i64,
    adhoc_count: i64,
    stations: Vec<Station>,
    delete_at: i64,
    rehearsal_scans: i64,
}

pub fn load(conn: &Connection, id: &str) -> Result<Event, ApiError> {
    conn.query_row(
        "SELECT id, name, code, owner_id, start_at, end_at, rehearsal, badge_login, scope_type, scope_values, version, retention_extended
           FROM events WHERE id = ?",
        [id],
        |r| {
            let (kind, values): (String, String) = (r.get("scope_type")?, r.get("scope_values")?);
            let scope = Scope::parse(&kind, &values)
                .ok_or_else(|| rusqlite::Error::FromSqlConversionFailure(9, Type::Text, format!("參加範圍資料錯誤：{kind} {values}").into()))?;
            Ok(Event {
                id: r.get("id")?,
                name: r.get("name")?,
                code: r.get("code")?,
                owner_id: r.get("owner_id")?,
                start_at: r.get("start_at")?,
                end_at: r.get("end_at")?,
                rehearsal: r.get("rehearsal")?,
                badge_login: r.get("badge_login")?,
                scope,
                version: r.get("version")?,
                retention_extended: r.get("retention_extended")?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| ApiError::not_found("找不到這個活動"))
}

pub async fn detail(db: Db, Path(id): Path<String>) -> Result<Json<EventDetail>, ApiError> {
    let conn = db.lock();
    let event = load(&conn, &id)?;
    let stations = conn
        .prepare(
            "SELECT s.*, CASE WHEN s.gift_mode = 'prize' AND s.prize_draw = 1 THEN 'draw' ELSE s.gift_mode END AS mode,
                    (SELECT COUNT(*) FROM prizes p WHERE p.station_id = s.id) AS prize_count
               FROM stations s WHERE s.event_id = ? ORDER BY s.sort_order, s.rowid",
        )?
        .query_map([&id], |r| {
            Ok(Station {
                id: r.get("id")?,
                name: r.get("name")?,
                kind: r.get("kind")?,
                require_checkin: r.get("require_checkin")?,
                gift_mode: r.get("mode")?,
                gift_quantity: r.get("gift_quantity")?,
                prize_count: r.get("prize_count")?,
                sort_order: r.get("sort_order")?,
                passed_count: r.get("passed_count")?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let members = event.scope.members(&id);
    let adhoc = event.scope.adhoc_only(&id);
    Ok(Json(EventDetail {
        owner_name: conn.query_row("SELECT name FROM users WHERE id = ?", [&event.owner_id], |r| r.get(0))?,
        member_count: conn.query_row("SELECT COUNT(*) FROM event_members WHERE event_id = ?", [&id], |r| r.get(0))?,
        adhoc_count: conn.query_row(
            &format!("SELECT COUNT(*) FROM employees e WHERE {} AND {}", members.sql, adhoc.sql),
            params_from_iter(members.binds.into_iter().chain(adhoc.binds)),
            |r| r.get(0),
        )?,
        stations,
        delete_at: event.end_at + if event.retention_extended { 30 } else { 10 } * DAY_MS,
        rehearsal_scans: conn.query_row("SELECT COUNT(*) FROM scans WHERE event_id = ? AND rehearsal = 1 AND voided_at IS NULL", [&id], |r| r.get(0))?,
        event,
    }))
}
