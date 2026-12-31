// 正式執行檔不要另外跳出黑色的命令列視窗
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod window;

use std::error::Error;
use std::io::ErrorKind;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::time::Duration;

use checkin_desktop::db::{connect, create_local_user, migrate, Db};
use checkin_desktop::{router, App};

const PORT: u16 = 47810;

/// CHECKIN_DB、CHECKIN_PORT 給開發與測試用，平常不用設定
fn main() {
    if let Err(e) = start() {
        window::alert(&e.to_string());
        std::process::exit(1);
    }
}

fn start() -> Result<(), Box<dyn Error>> {
    let path = match std::env::var_os("CHECKIN_DB") {
        Some(p) => PathBuf::from(p),
        None => PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("找不到 LOCALAPPDATA")?).join("checkin-system").join("checkin.db"),
    };
    let dir = path.parent().ok_or("資料庫路徑不正確")?;
    let port = std::env::var("CHECKIN_PORT").ok().map_or(Ok(PORT), |p| p.parse())?;
    // 埠號固定，畫面設定才會保留，也用來確認程式是不是已經開著
    let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
        Err(e) if e.kind() == ErrorKind::AddrInUse => return focus_running(port),
        l => l?,
    };
    let db = open(&path).map_err(|e| format!("資料庫打不開，請確認磁碟還有空間，或把檔案備份後聯絡資訊人員。\n\n{}\n{e}", path.display()))?;
    #[cfg(not(feature = "parity"))]
    wry::webview_version()
        .map_err(|_| "這台電腦缺少 Microsoft Edge WebView2 執行階段。\n請在有網路的地方下載安裝後再開啟：\nhttps://developer.microsoft.com/microsoft-edge/webview2/")?;

    let origin = format!("http://{}", listener.local_addr()?);
    listener.set_nonblocking(true)?;
    let runtime = tokio::runtime::Runtime::new()?;
    runtime.spawn(async {
        let listener = tokio::net::TcpListener::from_std(listener).expect("監聽已經成功");
        axum::serve(listener, router(App::new(db))).await
    });
    // npm run test:desktop 只需要 API，不開視窗
    if cfg!(feature = "parity") {
        println!("{origin}");
        loop {
            std::thread::park();
        }
    }
    window::run(origin, dir)
}

fn open(path: &Path) -> Result<Db, Box<dyn Error>> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut conn = connect(path)?;
    migrate(&mut conn)?;
    create_local_user(&conn)?;
    Ok(Db::new(conn))
}

/// 連點兩次時，先開的那個可能還沒顯示視窗，所以多找幾次
fn focus_running(port: u16) -> Result<(), Box<dyn Error>> {
    for _ in 0..20 {
        if window::focus_running() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err(format!("連接埠 {port} 被其他程式使用，請關閉那個程式或重新開機後再試。").into())
}
