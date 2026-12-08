-- 通行金鑰（WebAuthn）：後台帳號可以用 Face ID、指紋、Windows Hello 登入，密碼仍可使用
-- 管理員重設某人的密碼時，會一併刪除那個人的通行金鑰
CREATE TABLE user_passkeys (
  id           TEXT PRIMARY KEY,           -- credential ID（base64url）
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   TEXT NOT NULL,              -- COSE 公鑰（base64url）
  counter      INTEGER NOT NULL DEFAULT 0,
  transports   TEXT,                       -- 逗號分隔，例如 internal,hybrid
  name         TEXT NOT NULL,              -- 新增時依瀏覽器判斷的裝置名稱，例如 iPhone
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX idx_user_passkeys_user ON user_passkeys(user_id);
