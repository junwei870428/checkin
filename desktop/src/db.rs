//! 單機版的資料庫：一個 SQLite 檔案，跟線上版執行同一份 migrations

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use include_dir::{include_dir, Dir};
use rusqlite::Connection;
use tokio::sync::broadcast;

/// 單機版不用登入，活動與操作紀錄都記在這個使用者
pub const LOCAL_USER: &str = "local";

static MIGRATIONS: Dir = include_dir!("$CARGO_MANIFEST_DIR/../migrations");

/// 唯一的資料庫連線，拿著鎖的期間不會有別的請求寫入
#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
    /// 看板要重新讀取時送出活動編號
    pub board: broadcast::Sender<String>,
}

impl Db {
    pub fn new(conn: Connection) -> Self {
        Db { conn: Arc::new(Mutex::new(conn)), board: broadcast::Sender::new(64) }
    }

    /// 前一個請求中途出錯時交易已經復原，連線可以繼續用
    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    // synchronous = FULL：畫面顯示成功的紀錄，斷電也不會不見
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;")?;
    Ok(conn)
}

/// 執行還沒執行過的 migration。檔名開頭的數字就是版本，記在 user_version
pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let done: u32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    let mut files: Vec<(u32, &str)> = MIGRATIONS
        .files()
        .map(|f| {
            let name = f.path().to_str().expect("migration 檔名是英數字");
            let version = name.split('_').next().and_then(|n| n.parse().ok()).expect("migration 檔名開頭是數字");
            (version, f.contents_utf8().expect("migration 是 UTF-8"))
        })
        .collect();
    files.sort();
    for (version, sql) in files.into_iter().filter(|(v, _)| *v > done) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

pub fn create_local_user(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO users (id, username, name, role, pwd_salt, pwd_hash, created_at) VALUES (?, ?, '本機', 'admin', '', '', 0) ON CONFLICT DO NOTHING",
        [LOCAL_USER, LOCAL_USER],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 重複執行_migration_結果相同() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let schema = |c: &Connection| -> String {
            c.query_row("SELECT group_concat(sql, ';') FROM sqlite_master", [], |r| r.get(0)).unwrap()
        };
        let before = schema(&conn);
        assert!(before.contains("CREATE TABLE prizes"));
        migrate(&mut conn).unwrap();
        assert_eq!(schema(&conn), before);
        let version: usize = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, MIGRATIONS.files().count());
    }
}
