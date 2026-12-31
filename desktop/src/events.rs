//! 活動，對應 src/worker/routes/events.ts

use std::collections::HashSet;

use axum::extract::Path;
use axum::http::StatusCode;
use axum::Json;
use rusqlite::types::Type;
use rusqlite::{params_from_iter, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::ApiError;
use crate::request::{new_id, text, Body, Cx};
use crate::scope::Scope;

const DAY_MS: i64 = 86_400_000;
const NAME_MAX: usize = 60;
const STATION_NAME_MAX: usize = 30;
const MAX_STATIONS: usize = 10;
const GIFT_QUANTITY_MAX: i64 = 100_000;
/// 活動結束後還能延長的時間
const GRACE_HOURS: i64 = 2;
/// JavaScript 的 Number.MAX_SAFE_INTEGER
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

const COLUMNS: &str = "id, name, code, owner_id, start_at, end_at, rehearsal, badge_login, scope_type, scope_values, version, retention_extended";
/// 關卡表的別名固定是 s
pub const GIFT_MODE: &str = "CASE WHEN s.gift_mode = 'prize' AND s.prize_draw = 1 THEN 'draw' ELSE s.gift_mode END";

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

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    NotStarted,
    Rehearsal,
    Live,
    Ended,
}

impl Phase {
    pub fn at(start_at: i64, end_at: i64, rehearsal: bool, now: i64) -> Phase {
        if now >= end_at {
            Phase::Ended
        } else if now >= start_at {
            Phase::Live
        } else if rehearsal {
            Phase::Rehearsal
        } else {
            Phase::NotStarted
        }
    }
}

impl Event {
    fn from_row(r: &Row) -> rusqlite::Result<Event> {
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
    }

    pub fn phase(&self, now: i64) -> Phase {
        Phase::at(self.start_at, self.end_at, self.rehearsal, now)
    }

    /// 操作紀錄裡的活動名稱
    pub fn label(&self) -> String {
        label(&self.name, &self.code)
    }

    fn delete_at(&self) -> i64 {
        self.end_at + if self.retention_extended { 30 } else { 10 } * DAY_MS
    }
}

fn label(name: &str, code: &str) -> String {
    format!("{name}（{code}）")
}

fn stale() -> ApiError {
    ApiError::conflict("stale", "活動設定已被其他人或其他裝置修改，請重新整理後再改")
}

pub fn load(conn: &Connection, id: &str) -> Result<Event, ApiError> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM events WHERE id = ?"), [id], Event::from_row)
        .optional()?
        .ok_or_else(|| ApiError::not_found("找不到這個活動"))
}

/// 設定變了，畫面上舊的版本就不能再存
pub fn bump_version(conn: &Connection, id: &str) -> rusqlite::Result<usize> {
    conn.execute("UPDATE events SET version = version + 1 WHERE id = ?", [id])
}

/// 已通過人數只看紀錄。新增紀錄時資料庫會自己加，撤銷與演練轉正式才要重算
pub fn recount(conn: &Connection, id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE stations SET passed_count = (SELECT COUNT(*) FROM scans s WHERE s.station_id = stations.id AND s.rehearsal = 0 AND s.voided_at IS NULL)
          WHERE event_id = ?",
        [id],
    )
}

fn rehearsal_scans(conn: &Connection, id: &str) -> rusqlite::Result<i64> {
    conn.query_row("SELECT COUNT(*) FROM scans WHERE event_id = ? AND rehearsal = 1 AND voided_at IS NULL", [id], |r| r.get(0))
}

pub async fn detail(cx: Cx, Path(id): Path<String>) -> Result<Json<EventDetail>, ApiError> {
    cx.read(|c| {
        let event = load(c, &id)?;
        let stations = c
            .prepare(&format!(
                "SELECT s.*, {GIFT_MODE} AS mode, (SELECT COUNT(*) FROM prizes p WHERE p.station_id = s.id) AS prize_count
                   FROM stations s WHERE s.event_id = ? ORDER BY s.sort_order, s.rowid"
            ))?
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
            owner_name: c.query_row("SELECT name FROM users WHERE id = ?", [&event.owner_id], |r| r.get(0))?,
            member_count: c.query_row("SELECT COUNT(*) FROM event_members WHERE event_id = ?", [&id], |r| r.get(0))?,
            adhoc_count: c.query_row(
                &format!("SELECT COUNT(*) FROM employees e WHERE {} AND {}", members.sql, adhoc.sql),
                params_from_iter(members.binds.into_iter().chain(adhoc.binds)),
                |r| r.get(0),
            )?,
            stations,
            delete_at: event.delete_at(),
            rehearsal_scans: rehearsal_scans(c, &id)?,
            event,
        }))
    })
}

pub async fn list(cx: Cx) -> Result<Json<Vec<Value>>, ApiError> {
    cx.read(|c| {
        let events = c
            .prepare(&format!("SELECT {COLUMNS}, (SELECT u.name FROM users u WHERE u.id = events.owner_id) AS owner_name FROM events ORDER BY start_at DESC"))?
            .query_map([], |r| Ok((Event::from_row(r)?, r.get("owner_name")?)))?
            .collect::<rusqlite::Result<Vec<(Event, String)>>>()?;
        let mut stations = c.prepare("SELECT id, name, kind, passed_count FROM stations WHERE event_id = ? ORDER BY sort_order, rowid")?;
        let mut out = vec![];
        for (e, owner_name) in events {
            let s = e.scope.expected(&e.id);
            let total: i64 = c.query_row(&format!("SELECT COUNT(*) FROM employees e WHERE {}", s.sql), params_from_iter(s.binds), |r| r.get(0))?;
            let stations = stations
                .query_map([&e.id], |r| {
                    Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "kind": r.get::<_, String>(2)?, "passedCount": r.get::<_, i64>(3)? }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            out.push(json!({
                "id": e.id, "name": e.name, "code": e.code, "ownerId": e.owner_id, "ownerName": owner_name, "startAt": e.start_at, "endAt": e.end_at,
                "rehearsal": e.rehearsal, "deleteAt": e.delete_at(), "total": total, "stations": stations,
            }));
        }
        Ok(Json(out))
    })
}

fn parse_name(b: &Value) -> Result<String, ApiError> {
    text(&b["name"], NAME_MAX).ok_or_else(|| ApiError::bad(format!("請輸入活動名稱（{NAME_MAX} 字以內）")))
}

fn parse_times(b: &Value) -> Result<(i64, i64), ApiError> {
    let time = |k: &str| b[k].as_i64().filter(|t| (1..=MAX_SAFE_INTEGER).contains(t));
    let (Some(start), Some(end)) = (time("startAt"), time("endAt")) else { return Err(ApiError::bad("請輸入開始與結束時間")) };
    if end <= start {
        return Err(ApiError::bad("結束時間必須晚於開始時間"));
    }
    Ok((start, end))
}

pub async fn create(cx: Cx, Body(b): Body) -> Result<(StatusCode, Json<Value>), ApiError> {
    let name = parse_name(&b)?;
    let code = b["code"].as_str().unwrap_or("").trim().to_uppercase();
    if !(2..=8).contains(&code.len()) || !code.bytes().all(|x| x.is_ascii_alphanumeric()) {
        return Err(ApiError::bad("帳號代碼必須是 2 到 8 碼英文字母或數字"));
    }
    let (start_at, end_at) = parse_times(&b)?;
    if end_at <= cx.now {
        return Err(ApiError::bad("結束時間必須晚於現在"));
    }
    cx.tx(|c| {
        if c.query_row("SELECT EXISTS (SELECT 1 FROM events WHERE code = ?)", [&code], |r| r.get(0))? {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "code_taken", format!("帳號代碼 {code} 已被其他活動使用，請換一個")));
        }
        let id = new_id(c)?;
        c.execute(
            "INSERT INTO events (id, name, code, owner_id, start_at, end_at, rehearsal, scope_type, scope_values, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, 'all', '[]', ?)",
            (&id, &name, &code, &cx.actor_id, start_at, end_at, cx.now),
        )?;
        // 摸彩活動只有領獎關卡，沒有入場報到
        let stations: &[_] = if b["lottery"] == true {
            &[("摸彩領獎", "gift", false, "prize")]
        } else {
            &[("入場報到", "checkin", false, "souvenir"), ("領取禮品", "gift", true, "souvenir")]
        };
        for (i, (name, kind, require_checkin, gift_mode)) in stations.iter().enumerate() {
            c.execute(
                "INSERT INTO stations (id, event_id, name, kind, require_checkin, sort_order, gift_mode) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (new_id(c)?, &id, name, kind, require_checkin, i, gift_mode),
            )?;
        }
        cx.audit(c, "event_create", &label(&name, &code), Some(&id))?;
        Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
    })
}

fn parse_scope(v: &Value) -> Result<Scope, ApiError> {
    match v["type"].as_str() {
        Some("all") => Ok(Scope::All),
        Some("list") => Ok(Scope::List),
        Some("plants") => {
            let wrong = || ApiError::bad("廠別格式錯誤");
            let raw = v["plants"].as_array().filter(|a| a.len() <= 500).ok_or_else(wrong)?;
            let plants = unique(raw.iter().map(|x| text(x, 100)).collect::<Option<Vec<_>>>().ok_or_else(wrong)?);
            if plants.is_empty() {
                return Err(ApiError::bad("請至少選擇一個廠別"));
            }
            Ok(Scope::Plants { plants })
        }
        Some("depts") => {
            let wrong = || ApiError::bad("部門格式錯誤");
            let raw = v["depts"].as_array().filter(|a| a.len() <= 2000).ok_or_else(wrong)?;
            let pair = |x: &Value| match x.as_array()?.as_slice() {
                [plant, dept] => Some((text(plant, 100)?, text(dept, 100)?)),
                _ => None,
            };
            let depts = unique(raw.iter().map(pair).collect::<Option<Vec<_>>>().ok_or_else(wrong)?);
            if depts.is_empty() {
                return Err(ApiError::bad("請至少選擇一個部門"));
            }
            Ok(Scope::Depts { depts })
        }
        _ => Err(ApiError::bad("參加範圍格式錯誤")),
    }
}

/// 去掉重複的，保留第一次出現的順序
fn unique<T: Clone + Eq + std::hash::Hash>(v: Vec<T>) -> Vec<T> {
    let mut seen = HashSet::new();
    v.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GiftMode {
    Souvenir,
    Prize,
    Draw,
}

impl GiftMode {
    pub fn parse(s: &str) -> Option<GiftMode> {
        match s {
            "souvenir" => Some(GiftMode::Souvenir),
            "prize" => Some(GiftMode::Prize),
            "draw" => Some(GiftMode::Draw),
            _ => None,
        }
    }

    /// 資料庫的 gift_mode 只有 souvenir、prize，現場抽是 prize 加上 prize_draw = 1
    fn columns(self) -> (&'static str, bool) {
        (if self == GiftMode::Souvenir { "souvenir" } else { "prize" }, self == GiftMode::Draw)
    }
}

struct StationInput {
    /// 沒有 id 是新增的關卡
    id: Option<String>,
    name: String,
    require_checkin: bool,
    /// 沒給時沿用原本的設定
    gift_mode: Option<GiftMode>,
    /// 沒給時沿用原本的設定，Some(None) 是不限數量
    gift_quantity: Option<Option<i64>>,
}

fn parse_station(s: &Value) -> Result<StationInput, ApiError> {
    let name = text(&s["name"], STATION_NAME_MAX).ok_or_else(|| ApiError::bad(format!("請輸入關卡名稱（{STATION_NAME_MAX} 字以內）")))?;
    let id = s.get("id").map(|v| v.as_str().map(str::to_owned).ok_or_else(|| ApiError::bad("關卡格式錯誤"))).transpose()?;
    let gift_mode = s.get("giftMode").map(|v| v.as_str().and_then(GiftMode::parse).ok_or_else(|| ApiError::bad("禮品類型格式錯誤"))).transpose()?;
    let quantity = |v: &Value| match v {
        Value::Null => Ok(None),
        v => v.as_i64().filter(|q| (1..=GIFT_QUANTITY_MAX).contains(q)).map(Some).ok_or_else(|| {
            ApiError::bad(format!("「{name}」的數量要填 1 到 {GIFT_QUANTITY_MAX} 的整數，不限數量請留空"))
        }),
    };
    let gift_quantity = s.get("giftQuantity").map(quantity).transpose()?;
    Ok(StationInput { id, require_checkin: s["requireCheckin"] == true, gift_mode, gift_quantity, name })
}

struct CurrentStation {
    id: String,
    name: String,
    checkin: bool,
    gift_mode: GiftMode,
    gift_quantity: Option<i64>,
    /// 已經有掃描紀錄
    used: bool,
}

struct StationSave {
    id: Option<String>,
    name: String,
    require_checkin: bool,
    gift_mode: GiftMode,
    gift_quantity: Option<i64>,
}

/// 依畫面送來的關卡，算出要儲存的內容與要刪除的關卡
fn plan_stations(current: &[CurrentStation], input: Vec<StationInput>) -> Result<(Vec<StationSave>, Vec<String>), ApiError> {
    let mut kept = HashSet::new();
    let mut saves = vec![];
    for s in input {
        let Some(id) = s.id else {
            let gift_mode = s.gift_mode.unwrap_or(GiftMode::Souvenir);
            let gift_quantity = if gift_mode == GiftMode::Souvenir { s.gift_quantity.flatten() } else { None };
            saves.push(StationSave { id: None, name: s.name, require_checkin: s.require_checkin, gift_mode, gift_quantity });
            continue;
        };
        let cur = current.iter().find(|c| c.id == id).filter(|_| kept.insert(id.clone())).ok_or_else(|| ApiError::bad("關卡資料已變更，請重新整理後再試"))?;
        if cur.checkin {
            saves.push(StationSave { id: Some(id), name: s.name, require_checkin: false, gift_mode: GiftMode::Souvenir, gift_quantity: None });
            continue;
        }
        let gift_mode = s.gift_mode.unwrap_or(cur.gift_mode);
        if cur.used && gift_mode != cur.gift_mode {
            return Err(ApiError::bad(format!("「{}」已有掃描紀錄，不能變更禮品類型", cur.name)));
        }
        let gift_quantity = if gift_mode == GiftMode::Souvenir { s.gift_quantity.unwrap_or(cur.gift_quantity) } else { None };
        saves.push(StationSave { id: Some(id), name: s.name, require_checkin: s.require_checkin, gift_mode, gift_quantity });
    }
    let mut deletes = vec![];
    for s in current.iter().filter(|s| !kept.contains(&s.id)) {
        if s.checkin {
            return Err(ApiError::bad("入場報到關卡不能刪除"));
        }
        if s.used {
            return Err(ApiError::bad(format!("「{}」已有掃描紀錄，不能刪除", s.name)));
        }
        deletes.push(s.id.clone());
    }
    Ok((saves, deletes))
}

/// 台灣時間，例如 12/5 09:30
fn taipei_time(conn: &Connection, t: i64) -> rusqlite::Result<String> {
    conn.query_row(
        "SELECT CAST(strftime('%m', x) AS INTEGER) || '/' || CAST(strftime('%d', x) AS INTEGER) || strftime(' %H:%M', x)
           FROM (SELECT datetime(? / 1000, 'unixepoch', '+8 hours') AS x)",
        [t],
        |r| r.get(0),
    )
}

pub async fn update(cx: Cx, Path(id): Path<String>, Body(b): Body) -> Result<Json<Value>, ApiError> {
    let now = cx.now;
    cx.tx(|c| {
        let ev = load(c, &id)?;
        let name = parse_name(&b)?;
        let (start_at, end_at) = parse_times(&b)?;
        let scope = parse_scope(&b["scope"])?;
        let stations = b["stations"].as_array().filter(|a| a.len() <= MAX_STATIONS).ok_or_else(|| ApiError::bad(format!("關卡最多 {MAX_STATIONS} 個")))?;
        let stations = stations.iter().map(parse_station).collect::<Result<Vec<_>, _>>()?;
        if b["version"].as_i64() != Some(ev.version) {
            return Err(stale());
        }
        let ended = ev.phase(now) == Phase::Ended;
        let extended = ended && end_at != ev.end_at;
        let can_extend = ended && now < ev.end_at + GRACE_HOURS * 3_600_000;
        if ended && !can_extend && (extended || start_at != ev.start_at) {
            return Err(ApiError::bad(format!("活動已結束超過 {GRACE_HOURS} 小時，開始與結束時間不能再修改")));
        }
        if ended && start_at != ev.start_at {
            return Err(ApiError::bad("活動已結束，開始時間不能再修改"));
        }
        if (extended || !ended) && end_at <= now {
            return Err(ApiError::bad(if ended { "新的結束時間必須晚於現在" } else { "結束時間必須晚於現在。要提早結束請用「立即結束活動」" }));
        }
        let current = c
            .prepare(&format!(
                "SELECT s.id, s.name, s.kind, {GIFT_MODE} AS mode, s.gift_quantity,
                        EXISTS (SELECT 1 FROM scans x WHERE x.event_id = s.event_id AND x.station_id = s.id) AS used
                   FROM stations s WHERE s.event_id = ?"
            ))?
            .query_map([&id], |r| {
                Ok(CurrentStation {
                    id: r.get("id")?,
                    name: r.get("name")?,
                    checkin: r.get::<_, String>("kind")? == "checkin",
                    gift_mode: GiftMode::parse(&r.get::<_, String>("mode")?).unwrap_or(GiftMode::Souvenir),
                    gift_quantity: r.get("gift_quantity")?,
                    used: r.get("used")?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let (saves, deletes) = plan_stations(&current, stations)?;

        let (scope_type, scope_values) = scope.columns();
        c.execute(
            "UPDATE events SET name = ?, start_at = ?, end_at = ?, scope_type = ?, scope_values = ?, version = version + 1 WHERE id = ?",
            (&name, start_at, end_at, scope_type, scope_values, &id),
        )?;
        for sid in deletes {
            c.execute("DELETE FROM prizes WHERE station_id = ?", [&sid])?;
            c.execute("DELETE FROM stations WHERE id = ?", [&sid])?;
        }
        for (i, s) in saves.into_iter().enumerate() {
            let (mode, draw) = s.gift_mode.columns();
            let Some(sid) = s.id else {
                c.execute(
                    "INSERT INTO stations (id, event_id, name, kind, require_checkin, sort_order, gift_mode, prize_draw, gift_quantity) VALUES (?, ?, ?, 'gift', ?, ?, ?, ?, ?)",
                    (new_id(c)?, &id, s.name, s.require_checkin, i, mode, draw, s.gift_quantity),
                )?;
                continue;
            };
            match s.gift_mode {
                // 清掉原本的獎項清單，避免得獎人被看不到的獎項佔住（已有紀錄的關卡不能改類型，所以沒有已領的獎項）
                GiftMode::Souvenir => c.execute("DELETE FROM prizes WHERE station_id = ?", [&sid])?,
                // 清掉事先指定的得獎人，得獎人改由刷卡時決定
                GiftMode::Draw => c.execute("UPDATE prizes SET winner = NULL WHERE station_id = ?", [&sid])?,
                GiftMode::Prize => 0,
            };
            c.execute(
                "UPDATE stations SET name = ?, require_checkin = ?, sort_order = ?, gift_mode = ?, prize_draw = ?, gift_quantity = ? WHERE id = ?",
                (s.name, s.require_checkin, i, mode, draw, s.gift_quantity, sid),
            )?;
        }
        if scope_type != ev.scope.columns().0 {
            c.execute("DELETE FROM event_adhoc_members WHERE event_id = ?", [&id])?;
        }
        let label = label(&name, &ev.code);
        if extended {
            let target = format!("{label}：結束時間從 {} 延到 {}", taipei_time(c, ev.end_at)?, taipei_time(c, end_at)?);
            cx.audit(c, "event_extend", &target, Some(&id))?;
        } else {
            cx.audit(c, "event_update", &label, Some(&id))?;
        }
        Ok(Json(json!({ "ok": true })))
    })
}

pub async fn set_rehearsal(cx: Cx, Path(id): Path<String>, Body(b): Body) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = load(c, &id)?;
        let on = b["on"].as_bool().ok_or_else(|| ApiError::bad("請指定開啟或關閉演練模式"))?;
        match ev.phase(cx.now) {
            Phase::Ended => return Err(ApiError::bad("活動已結束，不能切換演練模式")),
            Phase::Live => return Err(ApiError::bad("活動已開始，不能切換演練模式")),
            Phase::NotStarted | Phase::Rehearsal => {}
        }
        c.execute("UPDATE events SET rehearsal = ? WHERE id = ?", (on, &id))?;
        cx.notify_board(&id);
        cx.audit(c, if on { "event_rehearsal_on" } else { "event_rehearsal_off" }, &ev.label(), Some(&id))?;
        Ok(Json(json!({ "rehearsal": on })))
    })
}

pub async fn open_now(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = load(c, &id)?;
        match ev.phase(cx.now) {
            Phase::Ended => return Err(ApiError::bad("活動已結束，不能提早開放報到")),
            Phase::Live => return Err(ApiError::bad("活動已經開始，不需要提早開放報到")),
            Phase::NotStarted | Phase::Rehearsal => {}
        }
        c.execute("UPDATE events SET start_at = ?, rehearsal = 0, version = version + 1 WHERE id = ?", (cx.now, &id))?;
        cx.notify_board(&id);
        cx.audit(c, "event_open_now", &ev.label(), Some(&id))?;
        Ok(Json(json!({ "startAt": cx.now })))
    })
}

pub async fn close(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = load(c, &id)?;
        if ev.phase(cx.now) == Phase::Ended {
            return Err(ApiError::bad("活動已經結束"));
        }
        // 還沒開始就結束時保留原訂的開始時間，按錯再延長才會回到尚未開始或演練中，不會變成正式報到
        c.execute("UPDATE events SET end_at = ?, version = version + 1 WHERE id = ?", (cx.now, &id))?;
        cx.audit(c, "event_close", &ev.label(), Some(&id))?;
        Ok(Json(json!({ "endAt": cx.now })))
    })
}

pub async fn promote_rehearsal(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = load(c, &id)?;
        match ev.phase(cx.now) {
            Phase::Live => {}
            Phase::Ended => return Err(ApiError::bad("活動已結束，不能再把演練紀錄轉為正式")),
            Phase::NotStarted | Phase::Rehearsal => return Err(ApiError::bad("活動尚未開始，請先按「提早開放報到」再把演練紀錄轉為正式")),
        }
        const GATED: &str = "SELECT id FROM stations WHERE event_id = ?1 AND kind = 'gift' AND require_checkin = 1";
        let promote = |filter: String| {
            c.execute(
                &format!(
                    "UPDATE scans SET rehearsal = 0
                      WHERE event_id = ?1 AND rehearsal = 1 AND voided_at IS NULL
                        AND NOT EXISTS (
                          SELECT 1 FROM scans f
                           WHERE f.station_id = scans.station_id AND f.emp_no = scans.emp_no AND f.rehearsal = 0 AND f.voided_at IS NULL
                        )
                        AND (scans.prize_no IS NULL OR NOT EXISTS (
                          SELECT 1 FROM scans f
                           WHERE f.rehearsal = 0 AND f.voided_at IS NULL AND f.prize_no IS NOT NULL
                             AND ((f.station_id = scans.station_id AND f.prize_no = scans.prize_no) OR (f.event_id = scans.event_id AND f.emp_no = scans.emp_no))
                        ))
                        AND {filter}"
                ),
                [&id],
            )
        };
        // 先轉不用報到的關卡，需要先報到的關卡才看得到剛轉正式的報到紀錄
        let promoted = promote(format!("station_id NOT IN ({GATED})"))?
            + promote(format!(
                "station_id IN ({GATED})
                 AND EXISTS (
                   SELECT 1 FROM scans k JOIN stations ks ON ks.id = k.station_id
                    WHERE k.event_id = scans.event_id AND k.emp_no = scans.emp_no AND ks.kind = 'checkin' AND k.rehearsal = 0 AND k.voided_at IS NULL
                 )"
            ))?;
        cx.board_changed(c, &id)?;
        recount(c, &id)?;
        let skipped = rehearsal_scans(c, &id)?;
        cx.audit(c, "event_promote_rehearsal", &format!("{}：轉正式 {promoted} 筆，略過 {skipped} 筆", ev.label()), Some(&id))?;
        Ok(Json(json!({ "promoted": promoted, "skipped": skipped })))
    })
}

pub async fn clear_rehearsal(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = load(c, &id)?;
        let deleted = c.execute("DELETE FROM scans WHERE event_id = ? AND rehearsal = 1", [&id])?;
        c.execute("UPDATE events SET rehearsal = 0 WHERE id = ?", [&id])?;
        cx.board_changed(c, &id)?;
        cx.audit(c, "event_clear_rehearsal", &format!("{}：{deleted} 筆", ev.label()), Some(&id))?;
        Ok(Json(json!({ "deleted": deleted })))
    })
}

pub async fn delete(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = load(c, &id)?;
        for table in ["scans", "staff_accounts", "event_members", "event_adhoc_members", "prizes", "stations", "board_images"] {
            c.execute(&format!("DELETE FROM {table} WHERE event_id = ?"), [&id])?;
        }
        c.execute("DELETE FROM events WHERE id = ?", [&id])?;
        cx.audit(c, "event_delete", &ev.label(), Some(&id))?;
        Ok(Json(json!({ "ok": true })))
    })
}
