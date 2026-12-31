//! 得獎看板，對應 src/worker/routes/board.ts

use std::collections::{HashMap, HashSet};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use base64::Engine;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::broadcast::Receiver;

use crate::error::ApiError;
use crate::events::{self, Phase};
use crate::request::{Body, Cx};
use crate::theme::{self, Theme, SLIDES_MAX};

const BACKGROUNDS_MAX: usize = 3;
const DECODER: GeneralPurpose = GeneralPurpose::new(&STANDARD, GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent));

/// 網址可用的隨機碼
fn random_code(c: &Connection, bytes: u8) -> rusqlite::Result<String> {
    let raw: Vec<u8> = c.query_row("SELECT randomblob(?)", [bytes], |r| r.get(0))?;
    Ok(BASE64_URL_SAFE_NO_PAD.encode(raw))
}

struct Images {
    slides: Vec<String>,
    backgrounds: Vec<String>,
}

impl Images {
    fn load(c: &Connection, event_id: &str) -> rusqlite::Result<Images> {
        let of = |kind: &str| -> rusqlite::Result<Vec<String>> {
            c.prepare_cached("SELECT id FROM board_images WHERE event_id = ? AND kind = ? ORDER BY created_at")?.query_map((event_id, kind), |r| r.get(0))?.collect()
        };
        Ok(Images { slides: of("slide")?, backgrounds: of("bg")? })
    }

    fn all(&self) -> HashSet<String> {
        self.slides.iter().chain(&self.backgrounds).cloned().collect()
    }
}

/// 後台要的看板資料：連結、發布中的設定、草稿與圖庫
fn load_link(c: &Connection, event_id: &str) -> Result<Json<Value>, ApiError> {
    let images = Images::load(c, event_id)?;
    let all = images.all();
    let link = c.query_row("SELECT board_token, board_theme, board_draft, board_design_rev FROM events WHERE id = ?", [event_id], |r| {
        let (theme, draft): (Option<String>, Option<String>) = (r.get(1)?, r.get(2)?);
        Ok(json!({
            "token": r.get::<_, Option<String>>(0)?, "theme": theme::stored(theme.as_deref(), &all), "draft": draft.map(|d| theme::stored(Some(&d), &all)),
            "rev": r.get::<_, i64>(3)?, "images": images.slides, "backgrounds": images.backgrounds,
        }))
    })?;
    Ok(Json(link))
}

pub async fn get(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.read(|c| {
        events::load(c, &id)?;
        load_link(c, &id)
    })
}

/// 產生或重新產生看板連結，舊連結立即失效
pub async fn reset_link(cx: Cx, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        c.execute("UPDATE events SET board_token = ? WHERE id = ?", (random_code(c, 24)?, &id))?;
        cx.notify_board(&id);
        cx.audit(c, "board_link_reset", &ev.label(), Some(&id))?;
        load_link(c, &id)
    })
}

type Rev = Query<HashMap<String, String>>;

/// 開啟編輯畫面時拿到的 rev；沒帶是 None
fn design_rev(q: &Rev) -> Option<i64> {
    q.get("rev").filter(|s| s.bytes().all(|b| b.is_ascii_digit())).and_then(|s| s.parse().ok())
}

fn stale() -> ApiError {
    ApiError::conflict("stale", "剛剛有別人改了這個看板，你的調整還沒有存")
}

fn parse_theme(b: &Value) -> Result<Theme, ApiError> {
    theme::parse(b).map_err(ApiError::bad)
}

/// 發布：電視換成這份設定，草稿清掉
pub async fn publish(cx: Cx, Path(id): Path<String>, q: Rev, Body(b): Body) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        let theme = json!(parse_theme(&b)?).to_string();
        let changed = c.execute(
            "UPDATE events SET board_theme = ?1, board_draft = NULL, board_design_rev = board_design_rev + 1 WHERE id = ?2 AND (?3 IS NULL OR board_design_rev = ?3)",
            (theme, &id, design_rev(&q)),
        )?;
        if changed == 0 {
            return Err(stale());
        }
        cx.board_changed(c, &id)?;
        cx.audit(c, "board_theme_update", &ev.label(), Some(&id))?;
        load_link(c, &id)
    })
}

fn save_draft(c: &Connection, id: &str, q: &Rev, draft: Option<String>) -> Result<Json<Value>, ApiError> {
    let sql = "UPDATE events SET board_draft = ?, board_design_rev = board_design_rev + 1 WHERE id = ? AND board_design_rev = ?";
    if c.execute(sql, (draft, id, design_rev(q)))? == 0 {
        return Err(stale());
    }
    load_link(c, id)
}

/// 存草稿：只有後台看得到，電視不變
pub async fn put_draft(cx: Cx, Path(id): Path<String>, q: Rev, Body(b): Body) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        events::load(c, &id)?;
        save_draft(c, &id, &q, Some(json!(parse_theme(&b)?).to_string()))
    })
}

/// 放棄草稿，回到電視上的版面
pub async fn delete_draft(cx: Cx, Path(id): Path<String>, q: Rev) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        events::load(c, &id)?;
        save_draft(c, &id, &q, None)
    })
}

/// 輪播圖或背景圖：上傳後回傳 id，放進看板設定才會顯示
pub async fn add_image(cx: Cx, Path(id): Path<String>, Body(b): Body) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        let (kind, max, kb, label) = if b["kind"] == "bg" { ("bg", BACKGROUNDS_MAX, 600, "背景圖") } else { ("slide", SLIDES_MAX, 200, "輪播圖片") };
        // SVG 直接開啟時能執行程式，只收點陣圖
        let (mime, data) = b["data"]
            .as_str()
            .and_then(|s| theme::data_url(s, &["image/png", "image/jpeg", "image/webp"]))
            .ok_or_else(|| ApiError::bad("圖片只能是 PNG、JPG 或 WebP"))?;
        if data.len() * 3 / 4 > kb * 1024 {
            return Err(ApiError::bad(format!("圖片檔案太大，請小於 {kb}KB")));
        }
        let count: usize = c.query_row("SELECT COUNT(*) FROM board_images WHERE event_id = ? AND kind = ?", (&id, kind), |r| r.get(0))?;
        if count >= max {
            return Err(ApiError::bad(format!("每場活動最多 {max} 張{label}，請先刪除不用的圖片")));
        }
        let image_id = random_code(c, 12)?;
        c.execute(
            "INSERT INTO board_images (id, event_id, mime, data, created_at, kind) VALUES (?, ?, ?, ?, ?, ?)",
            (&image_id, &id, mime, data, cx.now, kind),
        )?;
        cx.audit(c, "board_image_add", &ev.label(), Some(&id))?;
        Ok(Json(json!({ "id": image_id })))
    })
}

/// 圖片本體；網址裡的 id 不會重複使用，可以長期快取
fn send_image(c: &Connection, event_id: &str, image_id: &str) -> Result<Response, ApiError> {
    let missing = || ApiError::not_found("找不到這張圖片");
    let (mime, data): (String, String) = c
        .query_row("SELECT mime, data FROM board_images WHERE id = ? AND event_id = ?", (image_id, event_id), |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(missing)?;
    let bytes = DECODER.decode(data).map_err(|_| missing())?;
    Ok(([(CONTENT_TYPE, mime), (CACHE_CONTROL, "private, max-age=31536000, immutable".to_owned())], bytes).into_response())
}

pub async fn image(cx: Cx, Path((id, image_id)): Path<(String, String)>) -> Result<Response, ApiError> {
    cx.read(|c| {
        events::load(c, &id)?;
        send_image(c, &id, &image_id)
    })
}

/// 刪除後看板上的圖片輪播自動拿掉這張
pub async fn delete_image(cx: Cx, Path((id, image_id)): Path<(String, String)>) -> Result<Json<Value>, ApiError> {
    cx.tx(|c| {
        let ev = events::load(c, &id)?;
        if c.execute("DELETE FROM board_images WHERE id = ? AND event_id = ?", (&image_id, &id))? == 0 {
            return Err(ApiError::not_found("找不到這張圖片"));
        }
        cx.board_changed(c, &id)?;
        cx.audit(c, "board_image_delete", &ev.label(), Some(&id))?;
        Ok(Json(json!({ "ok": true })))
    })
}

/// 看板連結上的隨機碼對應的活動
fn event_of(c: &Connection, token: &str) -> Result<String, ApiError> {
    c.query_row("SELECT id FROM events WHERE board_token = ?", [token], |r| r.get(0))
        .optional()?
        .ok_or_else(|| ApiError::not_found("看板連結無效，請向活動承辦人索取新的連結"))
}

pub async fn public_image(cx: Cx, Path((token, image_id)): Path<(String, String)>) -> Result<Response, ApiError> {
    cx.read(|c| send_image(c, &event_of(c, &token)?, &image_id))
}

/// 開著的看板連進來等通知；資料一變就收到 changed，再自己重新讀取
pub async fn live(cx: Cx, Path(token): Path<String>, ws: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>) -> Result<Response, ApiError> {
    let id = cx.read(|c| event_of(c, &token))?;
    let ws = ws.map_err(|_| ApiError::new(StatusCode::UPGRADE_REQUIRED, "upgrade_required", "需要 WebSocket"))?;
    let changes = cx.board_changes();
    Ok(ws.on_upgrade(move |socket| forward(socket, changes, id)))
}

async fn forward(mut socket: WebSocket, mut changes: Receiver<String>, event_id: String) {
    loop {
        let reply = tokio::select! {
            changed = changes.recv() => match changed {
                Ok(id) if id != event_id => continue,
                // 太多通知來不及收時漏掉的也算有變動
                Ok(_) | Err(RecvError::Lagged(_)) => "changed",
                Err(RecvError::Closed) => return,
            },
            message = socket.recv() => match message {
                Some(Ok(Message::Text(t))) if t.as_str() == "ping" => "pong",
                Some(Ok(_)) => continue,
                _ => return,
            },
        };
        if socket.send(reply.into()).await.is_err() {
            return;
        }
    }
}

/// 看板畫面的資料：獎項、得獎人姓名、部門（設定要顯示才送）與外觀，不含工號
pub async fn public(cx: Cx, Path(token): Path<String>, headers: HeaderMap) -> Result<Response, ApiError> {
    cx.read(|c| {
        let ev = events::load(c, &event_of(c, &token)?)?;
        let (rev, theme): (i64, Option<String>) = c.query_row("SELECT board_rev, board_theme FROM events WHERE id = ?", [&ev.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let rehearsal = ev.phase(cx.now) == Phase::Rehearsal;
        // 活動設定、得獎紀錄與演練狀態都沒變時回 304，不重查完整清單
        let etag = format!("\"{}-{rev}-{}\"", ev.version, i64::from(rehearsal));
        let known = headers.get(IF_NONE_MATCH).and_then(|v| v.to_str().ok()).map(|v| v.strip_prefix("W/").unwrap_or(v));
        if known == Some(etag.as_str()) {
            return Ok((StatusCode::NOT_MODIFIED, [(ETAG, etag)]).into_response());
        }
        let theme = theme::stored(theme.as_deref(), &Images::load(c, &ev.id)?.all());
        let mut stations: Vec<Value> = vec![];
        let mut st = c.prepare_cached(
            // 事先指定的關卡以填好的得獎人為準，只認本人的領獎紀錄：演練領過再換人時，舊的演練紀錄還在
            "SELECT s.id, s.name, s.prize_draw, p.no, p.name AS prize, e.name AS winner, e.dept, x.scanned_at
               FROM stations s
               JOIN prizes p ON p.station_id = s.id
               LEFT JOIN scans x ON x.station_id = p.station_id AND x.prize_no = p.no AND x.rehearsal = ? AND x.voided_at IS NULL
                                AND (s.prize_draw = 1 OR x.emp_no = p.winner)
               LEFT JOIN employees e ON e.emp_no = COALESCE(p.winner, x.emp_no)
              WHERE s.event_id = ? AND s.kind = 'gift' AND s.gift_mode = 'prize'
              ORDER BY s.sort_order, s.rowid, p.no",
        )?;
        let mut rows = st.query((rehearsal, &ev.id))?;
        while let Some(r) = rows.next()? {
            let id: String = r.get("id")?;
            if stations.last().is_none_or(|s| s["id"] != *id) {
                stations.push(json!({ "id": id, "name": r.get::<_, String>("name")?, "draw": r.get::<_, bool>("prize_draw")?, "prizes": [] }));
            }
            let dept: Option<String> = r.get("dept")?;
            let prize = json!({
                "no": r.get::<_, i64>("no")?, "name": r.get::<_, String>("prize")?, "winnerName": r.get::<_, Option<String>>("winner")?,
                "winnerDept": dept.filter(|_| theme.show_dept), "at": r.get::<_, Option<i64>>("scanned_at")?,
            });
            if let Some(prizes) = stations.last_mut().and_then(|s| s["prizes"].as_array_mut()) {
                prizes.push(prize);
            }
        }
        let body = json!({ "event": { "name": ev.name }, "rehearsal": rehearsal, "stations": stations, "theme": theme });
        Ok(([(ETAG, etag)], Json(body)).into_response())
    })
}
