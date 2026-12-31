//! 單機版後端：API 的路徑、欄位與錯誤訊息跟線上版（src/worker）相同，畫面不用分兩份。

mod audit;
mod checkin;
pub mod db;
mod employees;
mod error;
mod events;
mod members;
mod request;
mod scan;
mod scope;

use axum::extract::{DefaultBodyLimit, Request};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, HOST, ORIGIN, REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::Router;

use db::Db;
use error::ApiError;

/// 5,000 名員工的匯入內容約 1 MB
const MAX_BODY: usize = 20 * 1024 * 1024;

#[derive(Clone)]
pub struct App {
    db: Db,
    #[cfg(feature = "parity")]
    test_dbs: std::sync::Arc<std::sync::Mutex<std::collections::HashMap<String, Db>>>,
}

impl App {
    pub fn new(db: Db) -> Self {
        App {
            db,
            #[cfg(feature = "parity")]
            test_dbs: Default::default(),
        }
    }

    /// 測試各自有資料庫檔案，由測試端建好；同一個檔案的連線重複使用
    #[cfg(feature = "parity")]
    fn test_db(&self, path: &str) -> Result<Db, ApiError> {
        let mut dbs = self.test_dbs.lock().unwrap();
        if let Some(db) = dbs.get(path) {
            return Ok(db.clone());
        }
        let db = Db::new(db::connect(path.as_ref())?);
        dbs.insert(path.to_owned(), db.clone());
        Ok(db)
    }
}

/// 掃描畫面的 API
fn checkin_routes() -> Router<App> {
    Router::new()
        .route("/context", get(checkin::context))
        .route("/people", get(checkin::people))
        .route("/passed", get(checkin::passed))
        .route("/stations/{sid}/prizes/{no}", get(checkin::find_prize))
        .route("/scan", post(checkin::scan))
        .route("/void", post(checkin::void))
}

pub fn router(app: App) -> Router {
    let routes = Router::new();
    #[cfg(feature = "parity")]
    let routes = routes.nest("/api/checkin", checkin_routes());
    routes
        .nest("/api/events/{id}/checkin", checkin_routes())
        .route("/api/events", get(events::list).post(events::create))
        .route("/api/events/{id}", get(events::detail).put(events::update).delete(events::delete))
        .route("/api/events/{id}/rehearsal", post(events::set_rehearsal))
        .route("/api/events/{id}/open-now", post(events::open_now))
        .route("/api/events/{id}/close", post(events::close))
        .route("/api/events/{id}/promote-rehearsal", post(events::promote_rehearsal))
        .route("/api/events/{id}/clear-rehearsal", post(events::clear_rehearsal))
        .route("/api/events/{id}/logs", get(audit::event_logs))
        .route("/api/events/{id}/members", post(members::replace))
        .route("/api/events/{id}/members/preview", post(members::preview))
        .route("/api/events/{id}/members/lookup", get(members::lookup))
        .route("/api/events/{id}/members/add", post(members::add))
        .route("/api/events/{id}/members/{emp_no}", delete(members::remove))
        .route("/api/scope-options", get(members::scope_options))
        .route("/api/employees", get(employees::list).post(employees::create))
        .route("/api/employees/{emp_no}", patch(employees::update))
        .route("/api/employees/import-logs", get(employees::import_logs))
        .route("/api/employees/import/preview", post(employees::import_preview))
        .route("/api/employees/import/commit", post(employees::import_commit))
        .route("/api/audit-logs", get(audit::list))
        .fallback(|| async { ApiError::not_found("找不到這個 API") })
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn(guard))
        .with_state(app)
}

/// 只接受自己的畫面呼叫：別的網頁也連得到 127.0.0.1，要看 Host 與 Origin 才分得出來
fn from_own_page(h: &HeaderMap) -> bool {
    let Some(host) = h.get(HOST).and_then(|v| v.to_str().ok()) else { return false };
    let name = host.split(':').next();
    let local = name == Some("127.0.0.1") || name == Some("localhost");
    local && h.get(ORIGIN).is_none_or(|o| o.to_str().is_ok_and(|o| o.strip_prefix("http://") == Some(host)))
}

async fn guard(req: Request, next: Next) -> Response {
    if !from_own_page(req.headers()) {
        return ApiError::new(StatusCode::FORBIDDEN, "forbidden", "沒有權限").into_response();
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        let json = req.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_ascii_lowercase().starts_with("application/json"));
        if !json {
            return ApiError::new(StatusCode::BAD_REQUEST, "bad_content_type", "請以 JSON 格式送出").into_response();
        }
    }
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    h.entry(CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use tower::ServiceExt;

    async fn status(method: &str, headers: &[(&str, &str)]) -> StatusCode {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        let req = headers.iter().fold(Request::builder().method(method).uri("/api/events/x"), |r, (k, v)| r.header(*k, *v));
        router(App::new(Db::new(conn))).oneshot(req.body(Body::empty()).unwrap()).await.unwrap().status()
    }

    #[tokio::test]
    async fn 只接受自己的畫面呼叫() {
        // 404 表示通過檢查、只是沒有這個活動
        assert_eq!(status("GET", &[("host", "127.0.0.1:47810")]).await, 404);
        assert_eq!(status("GET", &[("host", "127.0.0.1:47810"), ("origin", "http://127.0.0.1:47810")]).await, 404);
        assert_eq!(status("GET", &[("host", "127.0.0.1:47810"), ("origin", "https://evil.example")]).await, 403);
        assert_eq!(status("GET", &[("host", "127.0.0.1:47810"), ("origin", "http://127.0.0.1:3000")]).await, 403);
        assert_eq!(status("GET", &[("host", "evil.example")]).await, 403);
        assert_eq!(status("GET", &[]).await, 403);
    }

    #[tokio::test]
    async fn 寫入只收_json() {
        assert_eq!(status("POST", &[("host", "localhost:1"), ("content-type", "text/plain")]).await, 400);
    }

    /// 20 個人同時刷卡，回傳每個人的 reason（通過是 null）。prize_no 有值時是扭蛋關卡，都輸入同一個編號
    async fn scan_together(quantity: Option<i64>, prize_no: Option<i64>) -> Vec<serde_json::Value> {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        db::create_local_user(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO events (id, name, code, owner_id, start_at, end_at, scope_type, created_at) VALUES ('ev', '活動', 'EV', 'local', 0, 9000000000000, 'all', 0);
             INSERT INTO stations (id, event_id, name, kind, sort_order) VALUES ('g', 'ev', '禮品', 'gift', 0);
             INSERT INTO prizes (event_id, station_id, no, name) VALUES ('ev', 'g', 1, '頭獎');
             WITH n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
             INSERT INTO employees (emp_no, name, dept, plant, active, updated_at) SELECT printf('%03d', i), '員工', '', '', 1, 0 FROM n;",
        )
        .unwrap();
        let gift_mode = if prize_no.is_some() { "prize" } else { "souvenir" };
        conn.execute("UPDATE stations SET gift_mode = ?, prize_draw = ?, gift_quantity = ?", (gift_mode, prize_no.is_some(), quantity)).unwrap();
        let app = router(App::new(Db::new(conn)));
        let start = std::sync::Arc::new(tokio::sync::Barrier::new(20));
        let scans: Vec<_> = (1..=20)
            .map(|i| {
                let (app, start) = (app.clone(), start.clone());
                let mut body = serde_json::json!({ "stationId": "g", "code": format!("{i:03}") });
                if let Some(no) = prize_no {
                    body["prizeNo"] = no.into();
                }
                let req = Request::post("/api/events/ev/checkin/scan").header("host", "localhost").header("content-type", "application/json");
                let req = req.body(Body::from(body.to_string())).unwrap();
                tokio::spawn(async move {
                    start.wait().await;
                    let res = app.oneshot(req).await.unwrap();
                    assert_eq!(res.status(), 200);
                    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
                    serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["reason"].take()
                })
            })
            .collect();
        let mut reasons = vec![];
        for s in scans {
            reasons.push(s.await.unwrap());
        }
        reasons
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 20)]
    async fn 同時刷卡不會多發() {
        let count = |reasons: &[serde_json::Value], r: serde_json::Value| reasons.iter().filter(|x| **x == r).count();
        let souvenir = scan_together(Some(10), None).await;
        assert_eq!((count(&souvenir, ().into()), count(&souvenir, "sold_out".into())), (10, 10));
        let draw = scan_together(None, Some(1)).await;
        assert_eq!((count(&draw, ().into()), count(&draw, "prize_taken".into())), (1, 19));
    }
}
