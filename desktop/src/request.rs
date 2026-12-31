//! 從請求取出 handler 要用的東西：資料庫、操作的人、現在時間、JSON 內容

use axum::body::Bytes;
use axum::extract::{FromRequest, FromRequestParts, Request};
use axum::http::request::Parts;
use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde_json::Value;
use tokio::sync::broadcast::Receiver;

use crate::db::{Db, LOCAL_USER};
use crate::error::ApiError;
use crate::App;

/// 一次請求的環境
pub struct Cx {
    db: Db,
    pub actor_id: String,
    /// 毫秒
    pub now: i64,
}

impl Cx {
    /// 在同一個交易裡查詢與寫入。f 回傳錯誤時全部復原
    pub fn tx<T>(&self, f: impl FnOnce(&Transaction) -> Result<T, ApiError>) -> Result<T, ApiError> {
        let mut conn = self.db.lock();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }

    pub fn read<T>(&self, f: impl FnOnce(&Connection) -> Result<T, ApiError>) -> Result<T, ApiError> {
        f(&self.db.lock())
    }

    /// 通知這場活動開著的看板重新讀取。在交易裡呼叫也可以，看板要等交易結束才讀得到
    pub fn notify_board(&self, event_id: &str) {
        // 沒有開著的看板時會回傳錯誤，不用處理
        let _ = self.db.board.send(event_id.to_owned());
    }

    /// 得獎看板要重新查完整清單：領獎、撤銷、改獎項、改外觀、清除或轉正式演練紀錄時執行
    pub fn board_changed(&self, conn: &Connection, event_id: &str) -> rusqlite::Result<()> {
        conn.execute("UPDATE events SET board_rev = board_rev + 1 WHERE id = ?", [event_id])?;
        self.notify_board(event_id);
        Ok(())
    }

    pub fn board_changes(&self) -> Receiver<String> {
        self.db.board.subscribe()
    }

    /// 寫入操作紀錄。event_id：跟某場活動有關的操作
    pub fn audit(&self, conn: &Connection, action: &str, target: &str, event_id: Option<&str>) -> Result<(), ApiError> {
        conn.execute(
            "INSERT INTO audit_logs (created_at, actor_id, action, target, event_id) VALUES (?, ?, ?, ?, ?)",
            (self.now, &self.actor_id, action, target, event_id),
        )?;
        Ok(())
    }
}

fn system_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

impl FromRequestParts<App> for Cx {
    type Rejection = ApiError;

    async fn from_request_parts(_parts: &mut Parts, app: &App) -> Result<Self, ApiError> {
        #[cfg(feature = "parity")]
        {
            let header = |k: &str| _parts.headers.get(k).and_then(|v| v.to_str().ok());
            if let Some(path) = header("x-test-db") {
                return Ok(Cx {
                    db: app.test_db(path)?,
                    actor_id: header("x-test-actor").unwrap_or(LOCAL_USER).to_owned(),
                    now: header("x-test-now").and_then(|v| v.parse().ok()).unwrap_or_else(system_now),
                });
            }
        }
        Ok(Cx { db: app.db.clone(), actor_id: LOCAL_USER.to_owned(), now: system_now() })
    }
}

/// JSON 內容，格式不對時是 Null，由各 API 的檢查回傳對應的訊息
pub struct Body(pub Value);

impl FromRequest<App> for Body {
    type Rejection = ApiError;

    async fn from_request(req: Request, app: &App) -> Result<Self, ApiError> {
        let bytes = Bytes::from_request(req, app).await.map_err(|_| ApiError::bad("送出的內容太大或沒有傳完"))?;
        Ok(Body(serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
    }
}

/// 字數跟畫面上 JavaScript 的 length 算法相同
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// 去掉前後空白後是 1 到 max 個字的字串
pub fn text(v: &Value, max: usize) -> Option<String> {
    let s = v.as_str()?.trim();
    (!s.is_empty() && js_len(s) <= max).then(|| s.to_owned())
}

pub fn new_id(conn: &Connection) -> rusqlite::Result<String> {
    conn.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))
}
