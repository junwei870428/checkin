use std::net::Ipv4Addr;
use std::path::PathBuf;

use checkin_desktop::db::{connect, create_local_user, migrate, Db};
use checkin_desktop::{router, App};

const PORT: u16 = 47810;

/// CHECKIN_DB、CHECKIN_PORT 給開發與測試用，平常不用設定
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = match std::env::var_os("CHECKIN_DB") {
        Some(p) => PathBuf::from(p),
        None => PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("找不到 LOCALAPPDATA")?).join("checkin-system").join("checkin.db"),
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut conn = connect(&path)?;
    migrate(&mut conn)?;
    create_local_user(&conn)?;
    let port = std::env::var("CHECKIN_PORT").ok().map_or(Ok(PORT), |p| p.parse())?;
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    println!("http://{}", listener.local_addr()?);
    axum::serve(listener, router(App::new(Db::new(conn)))).await?;
    Ok(())
}
