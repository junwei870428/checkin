//! 獎項清單與登記得獎人，對應 src/worker/routes/prizes.ts

use std::collections::{HashMap, HashSet};

use axum::extract::Path;
use axum::http::StatusCode;
use axum::Json;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde_json::{json, Value};

use crate::employees::Person;
use crate::error::ApiError;
use crate::events::{self, Event, GiftMode, GIFT_MODE};
use crate::request::{js_len, Body, Cx};

const MAX_PRIZES: usize = 500;
const NAME_MAX: usize = 100;
const WINNER_MAX: usize = 64;
/// 獎項編號的上限，扭蛋上的編號也是
pub const NO_MAX: i64 = 9999;

#[derive(Clone, PartialEq)]
struct Prize {
    no: i64,
    name: String,
    winner: Option<String>,
}

fn list<T: ToString>(xs: &[T]) -> String {
    let first = xs.iter().take(5).map(T::to_string).collect::<Vec<_>>().join("、");
    if xs.len() > 5 { format!("{first} 等 {} 筆", xs.len()) } else { first }
}

fn parse(v: &Value) -> Result<Vec<Prize>, ApiError> {
    let raw = v["prizes"].as_array().ok_or_else(|| ApiError::bad("獎項格式錯誤"))?;
    if raw.len() > MAX_PRIZES {
        return Err(ApiError::bad(format!("獎項最多 {MAX_PRIZES} 項")));
    }
    let mut out: Vec<Prize> = vec![];
    let mut nos = HashSet::new();
    let mut winners = HashMap::new();
    for x in raw {
        let no = x["no"].as_i64().filter(|n| (1..=NO_MAX).contains(n)).ok_or_else(|| ApiError::bad(format!("獎項編號要是 1 到 {NO_MAX} 的整數")))?;
        if !nos.insert(no) {
            return Err(ApiError::bad(format!("第 {no} 項重複了")));
        }
        let name = x["name"].as_str().unwrap_or("").trim();
        if name.is_empty() {
            return Err(ApiError::bad(format!("第 {no} 項的獎項名稱沒有填")));
        }
        if js_len(name) > NAME_MAX {
            return Err(ApiError::bad(format!("第 {no} 項的獎項名稱太長（{} 個字，最多 {NAME_MAX} 個字）", js_len(name))));
        }
        let winner = match &x["winner"] {
            Value::Null => None,
            Value::String(s) if js_len(s.trim()) <= WINNER_MAX => Some(s.trim().to_owned()).filter(|s| !s.is_empty()),
            _ => return Err(ApiError::bad(format!("第 {no} 項的得獎工號格式錯誤"))),
        };
        if let Some(w) = &winner {
            if let Some(dup) = winners.insert(w.clone(), no) {
                return Err(ApiError::bad(format!("工號 {w} 同時填在第 {dup} 項和第 {no} 項，一人最多得一項")));
            }
        }
        out.push(Prize { no, name: name.to_owned(), winner });
    }
    out.sort_by_key(|p| p.no);
    Ok(out)
}

/// 禮品關卡的名稱與類型
fn load_station(c: &Connection, event_id: &str, sid: &str) -> Result<(String, GiftMode), ApiError> {
    c.query_row(&format!("SELECT s.name, {GIFT_MODE} FROM stations s WHERE s.id = ? AND s.event_id = ? AND s.kind = 'gift'"), (sid, event_id), |r| {
        Ok((r.get(0)?, GiftMode::parse(&r.get::<_, String>(1)?).unwrap_or(GiftMode::Souvenir)))
    })
    .optional()?
    .ok_or_else(|| ApiError::not_found("找不到這個關卡"))
}

pub async fn get(cx: Cx, Path((id, sid)): Path<(String, String)>) -> Result<Json<Vec<Value>>, ApiError> {
    cx.read(|c| {
        events::load(c, &id)?;
        load_station(c, &id, &sid)?;
        // 現場抽的關卡沒有事先指定得獎人，得獎人就是領取紀錄上的人
        let rows = c
            .prepare(
                "SELECT p.no, p.name, COALESCE(p.winner, s.emp_no) AS winner, e.name AS winner_name, e.dept, s.scanned_at
                   FROM prizes p
                   LEFT JOIN scans s ON s.event_id = p.event_id AND s.station_id = p.station_id AND s.prize_no = p.no AND s.rehearsal = 0 AND s.voided_at IS NULL
                   LEFT JOIN employees e ON e.emp_no = COALESCE(p.winner, s.emp_no)
                  WHERE p.station_id = ? ORDER BY p.no",
            )?
            .query_map([&sid], |r| {
                Ok(json!({
                    "no": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "winner": r.get::<_, Option<String>>(2)?,
                    "winnerName": r.get::<_, Option<String>>(3)?, "winnerDept": r.get::<_, Option<String>>(4)?, "claimedAt": r.get::<_, Option<i64>>(5)?,
                }))
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Json(rows))
    })
}

/// 得獎人都要是在職、在參加名單內，而且沒有得到其他關卡的獎
fn check_winners(c: &Connection, ev: &Event, sid: &str, winners: &[&String]) -> Result<(), ApiError> {
    let json = json!(winners).to_string();
    let m = ev.scope.members(&ev.id);
    let mut binds = m.binds;
    binds.push(json.clone().into());
    let emps = c
        .prepare(&format!("SELECT e.emp_no, e.name, e.active, {} FROM employees e WHERE e.emp_no IN (SELECT value FROM json_each(?))", m.sql))?
        .query_map(params_from_iter(binds), |r| Ok((r.get(0)?, (r.get(1)?, r.get::<_, i64>(2)? == 1, r.get(3)?))))?
        .collect::<rusqlite::Result<HashMap<String, (String, bool, bool)>>>()?;
    let unknown: Vec<_> = winners.iter().filter(|w| !emps.contains_key(**w)).collect();
    if !unknown.is_empty() {
        return Err(ApiError::bad(format!("員工資料裡沒有這些工號：{}", list(&unknown))));
    }
    let labels = |wrong: fn(&(String, bool, bool)) -> bool| -> Vec<String> {
        winners.iter().filter(|w| wrong(&emps[**w])).map(|w| format!("{}（{w}）", emps[*w].0)).collect()
    };
    let inactive = labels(|e| !e.1);
    if !inactive.is_empty() {
        return Err(ApiError::bad(format!("這些員工已停用，不能當得獎人：{}", list(&inactive))));
    }
    let outside = labels(|e| !e.2);
    if !outside.is_empty() {
        let message = format!("這些員工不在這場活動的參加名單，刷卡時會被擋下：{}。請先到「名單與報表」臨時加入", list(&outside));
        return Err(ApiError::bad(message));
    }
    let other: Option<(String, i64, String)> = c
        .query_row(
            "SELECT w.winner, w.no, st.name
               FROM (SELECT winner, no, station_id FROM prizes WHERE event_id = ?1 AND winner IS NOT NULL
                     UNION ALL
                     SELECT emp_no, prize_no, station_id FROM scans WHERE event_id = ?1 AND prize_no IS NOT NULL AND rehearsal = 0 AND voided_at IS NULL) w
               JOIN stations st ON st.id = w.station_id
              WHERE w.station_id <> ?2 AND w.winner IN (SELECT value FROM json_each(?3)) LIMIT 1",
            (&ev.id, sid, &json),
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    match other {
        Some((winner, no, station)) => Err(ApiError::bad(format!("工號 {winner} 已經是「{station}」第 {no} 項的得獎人，一人最多得一項"))),
        None => Ok(()),
    }
}

pub async fn put(cx: Cx, Path((id, sid)): Path<(String, String)>, Body(b): Body) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        let prizes = parse(&b)?;
        let (station, mode) = load_station(c, &id, &sid)?;
        if mode == GiftMode::Souvenir {
            return Err(ApiError::bad(format!("「{station}」不是獎項關卡，請先到活動設定把禮品類型改成「獎項」")));
        }
        let winners: Vec<&String> = prizes.iter().filter_map(|p| p.winner.as_ref()).collect();
        if mode == GiftMode::Draw && !winners.is_empty() {
            return Err(ApiError::bad(format!("「{station}」是現場抽的關卡，得獎人在刷卡時輸入扭蛋編號決定，不用填得獎工號")));
        }
        // 目前的獎項與領取的人
        let now = c
            .prepare(
                "SELECT p.no, p.name, p.winner, s.emp_no FROM prizes p LEFT JOIN scans s
                     ON s.event_id = p.event_id AND s.station_id = p.station_id AND s.prize_no = p.no AND s.rehearsal = 0 AND s.voided_at IS NULL
                  WHERE p.station_id = ? ORDER BY p.no",
            )?
            .query_map([&sid], |r| Ok((Prize { no: r.get(0)?, name: r.get(1)?, winner: r.get(2)? }, r.get(3)?)))?
            .collect::<rusqlite::Result<Vec<(Prize, Option<String>)>>>()?;
        if let Some(base) = b.get("base") {
            // 跟 GET 給畫面的內容比：指定得獎人的關卡，得獎人空白但有領取紀錄時，畫面顯示的是領取的人
            let same = base.as_array().is_some_and(|base| {
                base.len() == now.len()
                    && base.iter().zip(&now).all(|(x, (p, claimed_by))| {
                        let shown = if mode == GiftMode::Draw { p.winner.as_ref() } else { p.winner.as_ref().or(claimed_by.as_ref()) };
                        x["no"] == p.no && x["name"] == *p.name && x["winner"] == json!(shown)
                    })
            });
            if !same {
                return Err(ApiError::conflict("stale", "獎項清單剛被別人改過，這次沒有存進去。請再按一次「儲存」，還是不行就重新整理這一頁"));
            }
        }
        check_winners(c, &ev, &sid, &winners)?;
        let next: HashMap<i64, &Option<String>> = prizes.iter().map(|p| (p.no, &p.winner)).collect();
        let locked: Vec<i64> = now.iter().filter(|(p, claimed_by)| claimed_by.is_some() && next.get(&p.no) != Some(&&p.winner)).map(|(p, _)| p.no).collect();
        if !locked.is_empty() {
            return Err(ApiError::bad(format!("第 {} 項已經領取，不能刪除或更換得獎人。要更換請先到名單撤銷領獎紀錄", list(&locked))));
        }

        c.execute("DELETE FROM prizes WHERE station_id = ?", [&sid])?;
        let mut insert = c.prepare("INSERT INTO prizes (station_id, event_id, no, name, winner) VALUES (?, ?, ?, ?, ?)")?;
        for p in &prizes {
            insert.execute((&sid, &id, p.no, &p.name, &p.winner))?;
        }
        events::bump_board(c, &id)?;
        let target = format!("{}／{station}：{} 項，已填得獎人 {} 項", ev.label(), prizes.len(), winners.len());
        cx.audit(c, "prize_update", &target, Some(&id))?;
        Ok(Json(json!({ "ok": true })))
    })
}

/// 登記得獎：填進這個獎項編號最小的空位
pub async fn register(cx: Cx, Path((id, sid)): Path<(String, String)>, Body(b): Body) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        let name = b["name"].as_str().unwrap_or("").trim();
        let code = b["code"].as_str().unwrap_or("").trim();
        if name.is_empty() {
            return Err(ApiError::bad("請先選擇獎項"));
        }
        if code.is_empty() {
            return Err(ApiError::bad("沒有讀到工號"));
        }
        if js_len(code) > WINNER_MAX {
            return Err(ApiError::bad(format!("掃描內容超過 {WINNER_MAX} 個字元，不是識別證的 QR code")));
        }
        let (station, mode) = load_station(c, &id, &sid)?;
        if mode != GiftMode::Prize {
            return Err(ApiError::bad(format!("「{station}」不是指定得獎人的獎項關卡，不能登記得獎人")));
        }
        let (quota, assigned, free): (i64, i64, Option<i64>) = c.query_row(
            "SELECT COUNT(*), COUNT(winner), MIN(iif(winner IS NULL, no, NULL)) FROM prizes WHERE station_id = ? AND name = ?",
            (&sid, name),
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        if quota == 0 {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "prize_not_found", format!("找不到獎項「{name}」，請重新整理後再選一次")));
        }
        let m = ev.scope.members(&id);
        let (person, active, in_scope) = c
            .query_row(
                &format!("SELECT e.*, {} AS in_scope FROM employees e WHERE e.emp_no = ?", m.sql),
                params_from_iter([m.binds, vec![code.to_owned().into()]].concat()),
                |r| Ok((Person::from_row(r)?, r.get::<_, i64>("active")? == 1, r.get::<_, bool>("in_scope")?)),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found(format!("員工資料裡沒有工號 {code}")))?;
        let who = person.label();
        let result = |no: i64, already: bool, assigned: i64| {
            Ok(Json(json!({ "prize": { "no": no, "name": name }, "employee": person, "already": already, "assigned": assigned, "quota": quota })))
        };
        // 這個人已經得到的獎：事先指定或登記的，以及現場抽領到的
        let won: Option<(i64, String, String, String)> = c
            .query_row(
                "SELECT w.no, p.name, w.station_id, st.name
                   FROM (SELECT station_id, no FROM prizes WHERE event_id = ?1 AND winner = ?2
                         UNION ALL
                         SELECT station_id, prize_no FROM scans WHERE event_id = ?1 AND emp_no = ?2 AND prize_no IS NOT NULL AND rehearsal = 0 AND voided_at IS NULL) w
                   JOIN prizes p ON p.station_id = w.station_id AND p.no = w.no JOIN stations st ON st.id = w.station_id",
                (&id, code),
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        if let Some((no, prize, won_at, station)) = won {
            // 沒收到回應而重送同一個人時當成成功
            if won_at == sid && prize == name {
                return result(no, true, assigned);
            }
            return Err(ApiError::conflict("already_won", format!("{who}已經得到「{station}」第 {no} 項「{prize}」，一人最多得一項")));
        }
        if !active {
            return Err(ApiError::conflict("inactive", format!("{who}已停用，不能當得獎人")));
        }
        if !in_scope {
            return Err(ApiError::conflict("out_of_scope", format!("{who}不在這場活動的參加名單。請先到「名單與報表」臨時加入")));
        }
        let no = free.ok_or_else(|| ApiError::conflict("prize_full", format!("「{name}」的 {quota} 個名額已滿")))?;
        c.execute("UPDATE prizes SET winner = ? WHERE station_id = ? AND no = ?", (code, &sid, no))?;
        events::bump_board(c, &id)?;
        cx.audit(c, "prize_winner_add", &format!("{}／{station}：第 {no} 項「{name}」{who}", ev.label()), Some(&id))?;
        result(no, false, assigned + 1)
    })
}

pub async fn unregister(cx: Cx, Path((id, sid, code)): Path<(String, String, String)>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        let (no, prize, station, name, claimed): (i64, String, String, Option<String>, bool) = c
            .query_row(
                "SELECT p.no, p.name, st.name, e.name,
                        EXISTS (SELECT 1 FROM scans s WHERE s.station_id = p.station_id AND s.prize_no = p.no AND s.rehearsal = 0 AND s.voided_at IS NULL)
                   FROM prizes p JOIN stations st ON st.id = p.station_id LEFT JOIN employees e ON e.emp_no = p.winner
                  WHERE p.event_id = ? AND p.station_id = ? AND p.winner = ?",
                (&id, &sid, &code),
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found(format!("工號 {code} 沒有登記在這個關卡")))?;
        let who = name.map_or(code.clone(), |n| format!("{n}（{code}）"));
        if claimed {
            return Err(ApiError::conflict("claimed", format!("{who}已經領走第 {no} 項「{prize}」，請先到「名單與報表」撤銷領獎紀錄")));
        }
        c.execute("UPDATE prizes SET winner = NULL WHERE station_id = ? AND no = ?", (&sid, no))?;
        events::bump_board(c, &id)?;
        cx.audit(c, "prize_winner_remove", &format!("{}／{station}：第 {no} 項「{prize}」{who}", ev.label()), Some(&id))?;
        Ok(Json(json!({ "ok": true })))
    })
}
