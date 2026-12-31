//! 建置好的畫面（npm run build:desktop），編譯時放進執行檔

use axum::http::header::{CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE};
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use include_dir::{include_dir, Dir};

static PAGES: Dir = include_dir!("$CARGO_MANIFEST_DIR/../dist/desktop");
/// 跟線上版的 public/_headers 相同
const CSP: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript",
        Some("css") => "text/css",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("webmanifest") => "application/manifest+json",
        _ => "application/octet-stream",
    }
}

/// 沒有這個檔案時回傳首頁，由畫面自己判斷網址
pub async fn serve(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let (path, file) = match PAGES.get_file(path) {
        Some(file) => (path, Some(file)),
        None => ("index.html", PAGES.get_file("index.html")),
    };
    let Some(file) = file else { return (StatusCode::NOT_FOUND, "還沒建置畫面，請先執行 npm run build:desktop").into_response() };
    // assets 的檔名含內容的雜湊，換了內容檔名就不同
    let cache = if path.starts_with("assets/") { "private, max-age=31536000, immutable" } else { "no-store" };
    ([(CONTENT_TYPE, content_type(path)), (CACHE_CONTROL, cache), (CONTENT_SECURITY_POLICY, CSP)], file.contents()).into_response()
}
