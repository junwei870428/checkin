//! 刷卡、撤銷與掃描畫面要的資料，對應 src/worker/routes/checkin.ts

use std::collections::HashMap;

use axum::extract::{FromRequestParts, Path, Query, RawPathParams};
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::Json;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::employees::Person;
use crate::error::ApiError;
use crate::events::{self, GiftMode, Phase, GIFT_MODE};
use crate::prizes::NO_MAX as PRIZE_NO_MAX;
use crate::request::{js_len, new_id, Body, Cx};
use crate::scan::{decide, ActiveScan, Decision, Draw, Employee, EventTimes, Issued, Previous, PrizeRef, Snapshot, Station, StationKind};
use crate::App;

const MAX_CODE: usize = 64;
const MAX_AHEAD_MS: i64 = 60_000;
const MAX_BEHIND_MS: i64 = 86_400_000;
const BAD_TIME: &str = "掃描時間不正確，請確認裝置的日期與時間";

fn bad_prize_no() -> ApiError {
    ApiError::bad(format!("獎項編號要是 1 到 {PRIZE_NO_MAX} 的整數"))
}

/// 掃描畫面的請求
pub struct Scanning {
    cx: Cx,
    event_id: Option<String>,
}

/// 刷卡的人
struct Scanner {
    event: events::Event,
    account: String,
    holder: String,
    user_id: Option<String>,
    allow_ended: bool,
}

impl FromRequestParts<App> for Scanning {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, ApiError> {
        let params = RawPathParams::from_request_parts(parts, app).await.map_err(|_| ApiError::not_found("找不到這個活動"))?;
        let event_id = params.iter().find(|(k, _)| *k == "id").map(|(_, v)| v.to_owned());
        Ok(Scanning { cx: Cx::from_request_parts(parts, app).await?, event_id })
    }
}

impl Scanning {
    fn scanner(&self, c: &Connection) -> Result<Scanner, ApiError> {
        if let Some(id) = &self.event_id {
            return Ok(Scanner {
                event: events::load(c, id)?,
                account: c.query_row("SELECT name FROM users WHERE id = ?", [&self.cx.actor_id], |r| r.get(0))?,
                holder: String::new(),
                user_id: Some(self.cx.actor_id.clone()),
                allow_ended: true,
            });
        }
        // 只有測試會走到這裡：用線上版報到帳號的測試檢查同一套規則
        let (event_id, account, holder): (String, _, _) =
            c.query_row("SELECT event_id, account, holder FROM staff_accounts WHERE id = ?", [&self.cx.actor_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(Scanner { event: events::load(c, &event_id)?, account, holder, user_id: None, allow_ended: false })
    }
}

/// 這個關卡已通過的人數，正式、演練分開算
fn passed_count(c: &Connection, station_id: &str, rehearsal: bool) -> rusqlite::Result<i64> {
    let sql = if rehearsal {
        "SELECT COUNT(*) FROM scans WHERE station_id = ? AND rehearsal = 1 AND voided_at IS NULL"
    } else {
        "SELECT passed_count FROM stations WHERE id = ?"
    };
    c.query_row(sql, [station_id], |r| r.get(0))
}

/// 這一項目前的有效領取紀錄是不是演練
fn claimed_in(c: &Connection, station_id: &str, no: i64) -> rusqlite::Result<Vec<bool>> {
    c.prepare_cached("SELECT rehearsal FROM scans WHERE station_id = ? AND prize_no = ? AND voided_at IS NULL")?
        .query_map((station_id, no), |r| r.get(0))?
        .collect()
}

pub async fn context(s: Scanning) -> Result<Json<Value>, ApiError> {
    s.cx.read(|c| {
        let ev = s.scanner(c)?.event;
        let phase = ev.phase(s.cx.now);
        let mut stations = c
            .prepare(&format!(
                "SELECT s.id, s.name, s.kind, s.require_checkin, s.passed_count, {GIFT_MODE} AS mode, s.gift_quantity,
                        (SELECT COUNT(*) FROM prizes p WHERE p.station_id = s.id) AS prize_count
                   FROM stations s WHERE s.event_id = ? ORDER BY s.sort_order, s.rowid"
            ))?
            .query_map([&ev.id], |r| {
                Ok(json!({
                    "id": r.get::<_, String>("id")?, "name": r.get::<_, String>("name")?, "kind": r.get::<_, String>("kind")?,
                    "requireCheckin": r.get::<_, bool>("require_checkin")?, "giftMode": r.get::<_, String>("mode")?,
                    "giftQuantity": r.get::<_, Option<i64>>("gift_quantity")?, "prizeCount": r.get::<_, i64>("prize_count")?,
                    "passedCount": r.get::<_, i64>("passed_count")?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if phase == Phase::Rehearsal {
            for x in &mut stations {
                x["passedCount"] = passed_count(c, x["id"].as_str().unwrap_or(""), true)?.into();
            }
        }
        let e = ev.scope.expected(&ev.id);
        let total: i64 = c.query_row(&format!("SELECT COUNT(*) FROM employees e WHERE {}", e.sql), params_from_iter(e.binds), |r| r.get(0))?;
        Ok(Json(json!({
            "event": { "id": ev.id, "name": ev.name, "startAt": ev.start_at, "endAt": ev.end_at, "rehearsal": ev.rehearsal },
            "phase": phase, "stations": stations, "scopeTotal": total,
        })))
    })
}

pub async fn people(s: Scanning) -> Result<Json<Vec<Person>>, ApiError> {
    s.cx.read(|c| {
        let ev = s.scanner(c)?.event;
        let m = ev.scope.members(&ev.id);
        let people = c
            .prepare(&format!("SELECT e.emp_no, e.name, e.dept, e.plant FROM employees e WHERE {} ORDER BY e.plant, e.dept, e.emp_no", m.sql))?
            .query_map(params_from_iter(m.binds), Person::from_row)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Json(people))
    })
}

/// 已通過的人。after 是上次拿到的 cursor，只回傳之後新增的
pub async fn passed(s: Scanning, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    let after = q.get("after").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0).max(0.0) as i64;
    s.cx.read(|c| {
        let ev = s.scanner(c)?.event;
        let rehearsal = ev.phase(s.cx.now) == Phase::Rehearsal;
        let rows = c
            .prepare("SELECT rowid, station_id, emp_no FROM scans WHERE event_id = ? AND rehearsal = ? AND rowid > ? AND voided_at IS NULL")?
            .query_map((&ev.id, rehearsal, after), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<Vec<(i64, String, String)>>>()?;
        let employees_at: i64 = c.query_row("SELECT COALESCE(MAX(updated_at), 0) FROM employees", [], |r| r.get(0))?;
        Ok(Json(json!({
            "cursor": rows.iter().map(|x| x.0).max().unwrap_or(after),
            "rehearsal": rehearsal,
            "event": { "startAt": ev.start_at, "endAt": ev.end_at, "rehearsal": ev.rehearsal },
            "serverNow": s.cx.now,
            "roster": format!("{}.{employees_at}", ev.version),
            "items": rows.into_iter().map(|x| (x.1, x.2)).collect::<Vec<_>>(),
        })))
    })
}

/// 現場抽：輸入扭蛋編號後先查是什麼獎項、發出去了沒，給工作人員核對。登記時 scan 會再檢查一次
pub async fn find_prize(s: Scanning, Path(p): Path<HashMap<String, String>>) -> Result<Json<PrizeRef>, ApiError> {
    let sid = &p["sid"];
    let no = p["no"].parse().ok().filter(|n| (1..=PRIZE_NO_MAX).contains(n)).ok_or_else(bad_prize_no)?;
    s.cx.read(|c| {
        let ev = s.scanner(c)?.event;
        let draw: bool =
            c.query_row(&format!("SELECT EXISTS (SELECT 1 FROM stations s WHERE s.id = ? AND s.event_id = ? AND {GIFT_MODE} = 'draw')"), (sid, &ev.id), |r| r.get(0))?;
        if !draw {
            return Err(ApiError::not_found("找不到這個關卡"));
        }
        let name: String = c
            .query_row("SELECT name FROM prizes WHERE station_id = ? AND no = ?", (sid, no), |r| r.get(0))
            .optional()?
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "no_such_prize", format!("沒有第 {no} 項，請確認扭蛋編號")))?;
        if claimed_in(c, sid, no)?.contains(&(ev.phase(s.cx.now) == Phase::Rehearsal)) {
            let message = format!("第 {no} 項「{name}」已經發出，請確認扭蛋編號；之前輸錯的紀錄請撤銷後重刷");
            return Err(ApiError::conflict("prize_taken", message));
        }
        Ok(Json(PrizeRef { no, name }))
    })
}

struct ScanInput {
    station_id: String,
    code: String,
    manual: bool,
    device: &'static str,
    client_id: Option<String>,
    scanned_at: Option<i64>,
    prize_no: Option<i64>,
}

fn parse_scan(b: &Value, now: i64) -> Result<ScanInput, ApiError> {
    let wrong = || ApiError::bad("掃描資料格式錯誤");
    let b = b.as_object().ok_or_else(wrong)?;
    let station_id = b.get("stationId").and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or_else(|| ApiError::bad("請選擇關卡"))?;
    let code = b.get("code").and_then(Value::as_str).unwrap_or("").trim();
    if code.is_empty() {
        return Err(ApiError::bad("沒有讀到工號"));
    }
    if js_len(code) > MAX_CODE {
        return Err(ApiError::bad(format!("掃描內容超過 {MAX_CODE} 個字元，不是識別證的 QR code")));
    }
    let manual = b.get("manual").map_or(Some(false), Value::as_bool).ok_or_else(wrong)?;
    let device = match b.get("device").map(Value::as_str) {
        None | Some(Some("desktop")) => "desktop",
        Some(Some("mobile")) => "mobile",
        _ => return Err(wrong()),
    };
    let is_id = |s: &&str| (8..=64).contains(&s.len()) && s.bytes().all(|x| x.is_ascii_alphanumeric() || x == b'-');
    let client_id = b.get("clientId").map(|v| v.as_str().filter(is_id).map(str::to_owned).ok_or_else(wrong)).transpose()?;
    let scanned_at = b
        .get("scannedAt")
        .map(|v| v.as_f64().map(|t| t as i64).filter(|t| *t <= now + MAX_AHEAD_MS).map(|t| t.min(now)).ok_or_else(|| ApiError::bad(BAD_TIME)))
        .transpose()?;
    let prize_no = b.get("prizeNo").map(|v| v.as_i64().filter(|n| (1..=PRIZE_NO_MAX).contains(n)).ok_or_else(bad_prize_no)).transpose()?;
    Ok(ScanInput { station_id: station_id.to_owned(), code: code.to_owned(), manual, device, client_id, scanned_at, prize_no })
}

fn previous(r: &rusqlite::Row) -> rusqlite::Result<Previous> {
    Ok(Previous { scanned_at: r.get("scanned_at")?, by_account: r.get("by_account")?, by_holder: r.get("by_holder")? })
}

fn scan_ref(id: &str, p: &Previous) -> Value {
    json!({ "id": id, "scannedAt": p.scanned_at, "byAccount": p.by_account, "byHolder": p.by_holder })
}

pub async fn scan(s: Scanning, Body(b): Body) -> Result<Json<Value>, ApiError> {
    let now = s.cx.now;
    s.cx.tx(|c| {
        let who = s.scanner(c)?;
        let ev = &who.event;
        let p = parse_scan(&b, now)?;
        let (sid, code) = (&p.station_id, &p.code);
        let at = p.scanned_at.unwrap_or(now);

        let station = c
            .prepare_cached(&format!("SELECT s.kind, s.require_checkin, {GIFT_MODE} AS mode, s.gift_quantity FROM stations s WHERE s.id = ? AND s.event_id = ?"))?
            .query_row((sid, &ev.id), |r| {
                Ok(Station {
                    id: sid.clone(),
                    kind: if r.get::<_, String>("kind")? == "checkin" { StationKind::Checkin } else { StationKind::Gift },
                    require_checkin: r.get("require_checkin")?,
                    gift_mode: GiftMode::parse(&r.get::<_, String>("mode")?).unwrap_or(GiftMode::Souvenir),
                    gift_quantity: r.get("gift_quantity")?,
                })
            })
            .optional()?
            .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "bad_station", "這個關卡不屬於本活動"))?;
        let employee = c
            .prepare_cached("SELECT emp_no, name, dept, plant, active FROM employees WHERE emp_no = ?")?
            .query_row([code], |r| Ok(Employee { person: Person::from_row(r)?, active: r.get("active")? }))
            .optional()?;

        // 沒收到回應而重送的同一筆：回傳原本的結果
        if let (Some(id), Some(e)) = (&p.client_id, &employee) {
            let mine = c
                .prepare_cached(
                    "SELECT s.scanned_at, s.rehearsal, s.by_account, s.by_holder, s.prize_no, COALESCE(p.name, '') AS prize_name
                       FROM scans s LEFT JOIN prizes p ON p.station_id = s.station_id AND p.no = s.prize_no
                      WHERE s.id = ? AND s.event_id = ? AND s.station_id = ?",
                )?
                .query_row((id, &ev.id, sid), |r| Ok((previous(r)?, r.get::<_, bool>("rehearsal")?, r.get::<_, Option<i64>>("prize_no")?, r.get::<_, String>("prize_name")?)))
                .optional()?;
            if let Some((prev, rehearsal, no, name)) = mine {
                return Ok(Json(json!({
                    "status": "ok", "reason": null, "rehearsal": rehearsal, "previous": null, "prize": no.map(|no| PrizeRef { no, name }),
                    "employee": e.person, "scan": scan_ref(id, &prev), "passedCount": passed_count(c, sid, rehearsal)?,
                })));
            }
        }
        if station.kind == StationKind::Gift && p.scanned_at.is_some() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "gift_online_only", "禮品關卡需要連線才能登記，請恢復連線後重新刷卡"));
        }
        if at < (now - MAX_BEHIND_MS).min(ev.start_at) {
            return Err(ApiError::bad(BAD_TIME));
        }

        let exists = |sql: &str, id: &str| -> rusqlite::Result<bool> { c.prepare_cached(sql)?.exists((id, code)) };
        let prize = if station.gift_mode == GiftMode::Prize {
            c.prepare_cached("SELECT no, name FROM prizes WHERE station_id = ? AND winner = ?")?
                .query_row((sid, code), |r| Ok(PrizeRef { no: r.get(0)?, name: r.get(1)? }))
                .optional()?
        } else {
            None
        };
        let draw = if station.gift_mode == GiftMode::Draw {
            let names: HashMap<i64, String> = c
                .prepare_cached(
                    "SELECT no, name FROM prizes WHERE station_id = ?1
                        AND (no = ?2 OR no IN (SELECT prize_no FROM scans WHERE station_id = ?1 AND emp_no = ?3 AND voided_at IS NULL))",
                )?
                .query_map((sid, p.prize_no, code), |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            Some(Draw {
                // 沒帶編號時先用假的獎項跑完其他檢查，全部通過才請工作人員輸入編號（避免先拆了扭蛋才發現不能領）
                requested: match p.prize_no {
                    None => Some(PrizeRef { no: 0, name: String::new() }),
                    Some(no) => names.get(&no).map(|name| PrizeRef { no, name: name.clone() }),
                },
                claimed_in: claimed_in(c, sid, p.prize_no.unwrap_or(0))?,
                preset_winner: exists("SELECT 1 FROM prizes WHERE event_id = ? AND winner = ?", &ev.id)?,
                names,
            })
        } else {
            None
        };
        let active_scans = c
            .prepare_cached(
                "SELECT s.station_id, st.kind, s.rehearsal, s.scanned_at, s.by_account, s.by_holder, s.prize_no
                   FROM stations st JOIN scans s ON s.station_id = st.id
                  WHERE st.event_id = ? AND s.emp_no = ? AND s.voided_at IS NULL",
            )?
            .query_map((&ev.id, code), |r| {
                Ok(ActiveScan {
                    station_id: r.get("station_id")?,
                    station_kind: if r.get::<_, String>("kind")? == "checkin" { StationKind::Checkin } else { StationKind::Gift },
                    rehearsal: r.get("rehearsal")?,
                    previous: previous(r)?,
                    prize_no: r.get("prize_no")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let needs_number = draw.is_some() && p.prize_no.is_none();
        let decision = decide(
            Snapshot {
                event: EventTimes { start_at: ev.start_at, end_at: ev.end_at, rehearsal: ev.rehearsal, scope: ev.scope.clone() },
                station,
                prize,
                draw,
                issued: Issued { formal: passed_count(c, sid, false)?, rehearsal: passed_count(c, sid, true)? },
                employee,
                is_member: exists("SELECT 1 FROM event_members WHERE event_id = ? AND emp_no = ?", &ev.id)?,
                is_adhoc: exists("SELECT 1 FROM event_adhoc_members WHERE event_id = ? AND emp_no = ?", &ev.id)?,
                active_scans,
            },
            at,
            now,
            who.allow_ended,
        );
        let (rehearsal, employee, prize) = match decision {
            Decision::Reject { reason, rehearsal, employee, prize } => {
                return Ok(Json(json!({
                    "status": "error", "reason": reason, "rehearsal": rehearsal, "employee": employee, "previous": null, "prize": prize, "scan": null,
                    "passedCount": passed_count(c, sid, rehearsal)?,
                })));
            }
            Decision::Dup { rehearsal, employee, previous, prize } => {
                return Ok(Json(json!({
                    "status": "dup", "reason": null, "rehearsal": rehearsal, "employee": employee, "previous": previous, "prize": prize, "scan": null,
                    "passedCount": passed_count(c, sid, rehearsal)?,
                })));
            }
            Decision::Insert { .. } if needs_number => {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "need_prize_no", "請輸入扭蛋上的獎項編號"));
            }
            Decision::Insert { rehearsal, employee, prize } => (rehearsal, employee, prize),
        };

        let id = match p.client_id {
            Some(id) => id,
            None => new_id(c)?,
        };
        c.prepare_cached(
            "INSERT INTO scans (id, event_id, station_id, emp_no, rehearsal, scanned_at, by_account, by_holder, by_user_id, device, manual, prize_no)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?
        .execute((&id, &ev.id, sid, &employee.emp_no, rehearsal, at, &who.account, &who.holder, &who.user_id, p.device, p.manual, prize.as_ref().map(|x| x.no)))?;
        if prize.is_some() {
            s.cx.board_changed(c, &ev.id)?;
        }
        let scan = scan_ref(&id, &Previous { scanned_at: at, by_account: who.account.clone(), by_holder: who.holder.clone() });
        Ok(Json(json!({
            "status": "ok", "reason": null, "rehearsal": rehearsal, "employee": employee, "prize": prize, "scan": scan, "previous": null,
            "passedCount": passed_count(c, sid, rehearsal)?,
        })))
    })
}

pub async fn void(s: Scanning, Body(b): Body) -> Result<Json<Value>, ApiError> {
    s.cx.tx(|c| {
        let who = s.scanner(c)?;
        let ev = &who.event;
        let scan_id = b["scanId"].as_str().filter(|x| !x.is_empty()).ok_or_else(|| ApiError::bad("請指定要撤銷的紀錄"))?;
        let (sid, rehearsal, voided_at, prize_no): (String, bool, Option<i64>, Option<i64>) = c
            .query_row("SELECT station_id, rehearsal, voided_at, prize_no FROM scans WHERE id = ? AND event_id = ?", (scan_id, &ev.id), |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?
            .ok_or_else(|| ApiError::not_found("找不到這筆紀錄"))?;
        if voided_at.is_some() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "already_voided", "此紀錄已撤銷"));
        }
        if !who.allow_ended && ev.phase(s.cx.now) == Phase::Ended {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "ended", "活動已結束，不能再撤銷紀錄"));
        }
        c.execute(
            "UPDATE scans SET voided_at = ?, voided_by = ?, voided_by_holder = ?, voided_by_user_id = ? WHERE id = ?",
            (s.cx.now, &who.account, &who.holder, &who.user_id, scan_id),
        )?;
        if prize_no.is_some() {
            s.cx.board_changed(c, &ev.id)?;
        }
        if !rehearsal {
            events::recount(c, &ev.id)?;
        }
        Ok(Json(json!({ "passedCount": passed_count(c, &sid, rehearsal)? })))
    })
}
