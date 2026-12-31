//! 看板外觀設定的檢查與舊格式轉換，對應 src/shared/board.ts 與 board-layout.ts

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::request::js_len;

const GRID_COLS: i64 = 24;
const GRID_ROWS: i64 = 18;
const TITLE_MAX: usize = 40;
const SUBTITLE_MAX: usize = 60;
const LOGO_MAX_BYTES: usize = 200 * 1024;
const DIM_MAX: i64 = 80;
const BLOCKS_MAX: usize = 20;
const BLOCK_WIDGETS_MAX: usize = 6;
const TICKER_MAX: usize = 200;
const NOTICE_TITLE_MAX: usize = 30;
const NOTICE_TEXT_MAX: usize = 200;
const SHORT_TEXT_MAX: usize = 30;
const QR_URL_MAX: usize = 500;
/// JavaScript 日期的上限
const TIME_MAX: i64 = 8_640_000_000_000_000;
pub const SLIDES_MAX: usize = 12;
const BAD_FORMAT: &str = "看板外觀設定格式不對";

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Widget {
    Title { align: &'static str },
    Count,
    Bunting,
    Ticker { text: String },
    Hero,
    List,
    Stats,
    Clock,
    Images { ids: Vec<String>, seconds: i64 },
    Notice { title: String, text: String },
    Countdown { label: String, at: i64, done: String },
    Qr { url: String, caption: String },
}

#[derive(Serialize)]
struct Block {
    x: i64,
    y: i64,
    w: i64,
    h: i64,
    widgets: Vec<Widget>,
    seconds: i64,
}

#[derive(Serialize)]
struct Background {
    image: String,
    fit: String,
    dim: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Theme {
    v: i64,
    preset: String,
    title: String,
    subtitle: String,
    bg: String,
    primary: String,
    accent: String,
    pub show_dept: bool,
    show_pending: bool,
    blocks: Vec<Block>,
    background: Option<Background>,
    reveal: String,
    scale: String,
    logo: Option<String>,
}

/// 圖片編號：16 個網址可用的字元
pub fn is_image_id(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(is_url_safe)
}

pub fn is_url_safe(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

/// data URL 的圖片格式與 base64 內容，格式要在 mimes 裡
pub fn data_url<'a>(s: &'a str, mimes: &[&str]) -> Option<(&'a str, &'a str)> {
    let (mime, data) = s.strip_prefix("data:")?.split_once(";base64,")?;
    let body = data.strip_suffix("==").or(data.strip_suffix('=')).unwrap_or(data);
    let base64 = !body.is_empty() && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/');
    (mimes.contains(&mime) && base64).then_some((mime, data))
}

/// 去掉前後空白後不超過 max 個字，可以是空的
fn short(v: &Value, max: usize) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| js_len(s) <= max).map(str::to_owned)
}

fn int(v: &Value, min: i64, max: i64) -> Option<i64> {
    v.as_i64().filter(|n| (min..=max).contains(n))
}

fn one_of(v: &Value, allowed: &[&str]) -> Option<String> {
    v.as_str().filter(|s| allowed.contains(s)).map(str::to_owned)
}

fn color(v: &Value) -> Option<String> {
    let hex = v.as_str()?.strip_prefix('#')?;
    (hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| format!("#{}", hex.to_ascii_uppercase()))
}

fn parse_widget(w: &Value) -> Result<Widget, String> {
    if !w.is_object() && !w.is_array() {
        return Err("元件格式不對".to_owned());
    }
    Ok(match w["type"].as_str().unwrap_or("") {
        "title" => Widget::Title { align: if w["align"] == "center" { "center" } else { "left" } },
        "count" => Widget::Count,
        "bunting" => Widget::Bunting,
        "hero" => Widget::Hero,
        "list" => Widget::List,
        "stats" => Widget::Stats,
        "clock" => Widget::Clock,
        "ticker" => {
            let text = short(&w["text"], TICKER_MAX).ok_or(format!("跑馬燈最多 {TICKER_MAX} 個字"))?;
            if text.is_empty() {
                return Err("跑馬燈請填文字".to_owned());
            }
            Widget::Ticker { text }
        }
        "images" => {
            let id = |x: &Value| x.as_str().filter(|s| is_image_id(s)).map(str::to_owned);
            let ids: Vec<String> =
                w["ids"].as_array().filter(|a| a.len() <= SLIDES_MAX).and_then(|a| a.iter().map(id).collect()).ok_or("圖片輪播格式不對")?;
            let seconds = int(&w["seconds"], 3, 60).ok_or("圖片輪播每張停留秒數要在 3～60 秒之間")?;
            let mut seen = HashSet::new();
            Widget::Images { ids: ids.into_iter().filter(|id| seen.insert(id.clone())).collect(), seconds }
        }
        "notice" => {
            let title = short(&w["title"], NOTICE_TITLE_MAX).ok_or(format!("公告標題最多 {NOTICE_TITLE_MAX} 個字"))?;
            let text = short(&w["text"], NOTICE_TEXT_MAX).ok_or(format!("公告內容最多 {NOTICE_TEXT_MAX} 個字"))?;
            if title.is_empty() && text.is_empty() {
                return Err("文字公告請填標題或內容".to_owned());
            }
            Widget::Notice { title, text }
        }
        "countdown" => Widget::Countdown {
            label: short(&w["label"], SHORT_TEXT_MAX).ok_or(format!("倒數說明最多 {SHORT_TEXT_MAX} 個字"))?,
            done: short(&w["done"], SHORT_TEXT_MAX).ok_or(format!("倒數結束文字最多 {SHORT_TEXT_MAX} 個字"))?,
            at: int(&w["at"], 1, TIME_MAX).ok_or("倒數計時請設定目標時間")?,
        },
        "qr" => {
            let link = |s: &str| s.strip_prefix("http://").or(s.strip_prefix("https://")).is_some_and(|x| !x.is_empty() && !x.contains(char::is_whitespace));
            let url = short(&w["url"], QR_URL_MAX).filter(|s| link(s)).ok_or("QR Code 請填 http:// 或 https:// 開頭的網址")?;
            Widget::Qr { url, caption: short(&w["caption"], SHORT_TEXT_MAX).ok_or(format!("QR Code 說明最多 {SHORT_TEXT_MAX} 個字"))? }
        }
        _ => return Err("有不認得的元件".to_owned()),
    })
}

fn parse_blocks(v: &Value) -> Result<Vec<Block>, String> {
    let raw = v.as_array().ok_or("看板版面格式不對")?;
    if raw.len() > BLOCKS_MAX {
        return Err(format!("看板最多放 {BLOCKS_MAX} 塊"));
    }
    let mut blocks: Vec<Block> = vec![];
    for b in raw {
        if !b.is_object() && !b.is_array() {
            return Err("看板版面格式不對".to_owned());
        }
        let rect = || {
            let (x, y) = (int(&b["x"], 0, GRID_COLS - 1)?, int(&b["y"], 0, GRID_ROWS - 1)?);
            Some((x, y, int(&b["w"], 1, GRID_COLS - x)?, int(&b["h"], 1, GRID_ROWS - y)?))
        };
        let (x, y, w, h) = rect().ok_or("有一塊超出畫面")?;
        if blocks.iter().any(|o| o.x < x + w && x < o.x + o.w && o.y < y + h && y < o.y + o.h) {
            return Err("有兩塊重疊了".to_owned());
        }
        let widgets = b["widgets"].as_array().filter(|a| !a.is_empty()).ok_or("每一塊至少要放一個元件")?;
        if widgets.len() > BLOCK_WIDGETS_MAX {
            return Err(format!("一塊最多放 {BLOCK_WIDGETS_MAX} 個元件"));
        }
        let seconds = int(&b["seconds"], 5, 300).ok_or("輪流顯示的秒數要在 5～300 秒之間")?;
        let widgets = widgets.iter().map(parse_widget).collect::<Result<_, _>>()?;
        blocks.push(Block { x, y, w, h, widgets, seconds });
    }
    blocks.sort_by_key(|b| (b.y, b.x));
    Ok(blocks)
}

/// 舊版型把標題列與跑馬燈中間的 h 列切成幾格，每格是 x、y、寬、高
fn cut(template: &str, h: i64) -> Option<Vec<[i64; 4]>> {
    let up = (h + 1) / 2;
    let quarter = (h + 2) / 4;
    Some(match template {
        "split23" => vec![[0, 0, 10, h], [10, 0, 14, h]],
        "split11" => vec![[0, 0, 12, h], [12, 0, 12, h]],
        "single" => vec![[0, 0, 24, h]],
        "topBottom" => vec![[0, 0, 24, h - quarter], [0, h - quarter, 24, quarter]],
        "mainSide" => vec![[0, 0, 14, h], [14, 0, 10, up], [14, up, 10, h - up]],
        "three" => vec![[0, 0, 8, h], [8, 0, 8, h], [16, 0, 8, h]],
        "four" => vec![[0, 0, 12, up], [12, 0, 12, up], [0, up, 12, h - up], [12, up, 12, h - up]],
        "right" => vec![[14, 0, 10, h]],
        _ => return None,
    })
}

/// 舊格式換成格子，看不懂的回傳 None
fn upgrade(t: &Map<String, Value>) -> Option<Value> {
    let part = |widget: Value| json!({ "widgets": [widget], "seconds": 15 });
    let (hero, list) = (part(json!({ "type": "hero" })), part(json!({ "type": "list" })));
    let (template, body) = match t.get("layout")?.as_str()? {
        "both" => ("split23", vec![hero, list]),
        "hero" => ("single", vec![hero]),
        "list" => ("single", vec![list]),
        other => (other, t.get("zones")?.as_array()?.clone()),
    };
    let ticker = t.get("ticker").map_or(Some(""), Value::as_str)?;
    let mut blocks = vec![];
    let mut place = |[x, y, w, h]: [i64; 4], part: &Value| {
        let mut b = json!({ "x": x, "y": y, "w": w, "h": h });
        if let (Some(b), Some(part)) = (b.as_object_mut(), part.as_object()) {
            b.extend(part.clone());
        }
        blocks.push(b);
    };
    let bunting = i64::from(t.get("bunting") == Some(&Value::Bool(true)));
    if bunting == 1 {
        place([0, 0, 24, 1], &part(json!({ "type": "bunting" })));
    }
    place([0, bunting, 18, 2], &part(json!({ "type": "title", "align": "left" })));
    place([18, bunting, 6, 2], &part(json!({ "type": "count" })));
    let top = bunting + 2;
    let bottom = i64::from(!ticker.trim().is_empty());
    for ([x, y, w, h], part) in cut(template, GRID_ROWS - top - bottom)?.into_iter().zip(&body) {
        place([x, top + y, w, h], part);
    }
    if bottom == 1 {
        place([0, GRID_ROWS - 1, 24, 1], &part(json!({ "type": "ticker", "text": ticker })));
    }
    let mut out = t.clone();
    out.insert("v".to_owned(), 2.into());
    out.insert("blocks".to_owned(), blocks.into());
    out.entry("reveal").or_insert("none".into());
    Some(out.into())
}

fn parse_background(v: &Value) -> Result<Option<Background>, String> {
    if v.is_null() {
        return Ok(None);
    }
    let parse = || {
        Some(Background {
            image: v["image"].as_str().filter(|s| is_image_id(s))?.to_owned(),
            fit: one_of(&v["fit"], &["cover", "contain"])?,
            dim: int(&v["dim"], 0, DIM_MAX)?,
        })
    };
    parse().map(Some).ok_or("背景圖設定格式不對".to_owned())
}

/// 檢查外觀設定，不合法時回傳錯誤訊息；舊格式先換成格子再檢查
pub fn parse(v: &Value) -> Result<Theme, String> {
    let raw = v.as_object().ok_or(BAD_FORMAT)?;
    let upgraded = if raw.contains_key("v") { None } else { upgrade(raw) };
    let t = upgraded.as_ref().unwrap_or(v);
    if t["v"] != 2 {
        return Err(BAD_FORMAT.to_owned());
    }
    let preset = one_of(&t["preset"], &["xmas", "redgold", "brand", "simple"]).ok_or("請選擇主題")?;
    let title = short(&t["title"], TITLE_MAX).ok_or(format!("看板標題最多 {TITLE_MAX} 個字"))?;
    let subtitle = short(&t["subtitle"], SUBTITLE_MAX).ok_or(format!("副標題最多 {SUBTITLE_MAX} 個字"))?;
    let [bg, primary, accent] = ["bg", "primary", "accent"].map(|k| color(&t[k]).ok_or("顏色格式不對"));
    let (bg, primary, accent) = (bg?, primary?, accent?);
    let show_dept = t["showDept"].as_bool().ok_or(BAD_FORMAT)?;
    // 舊設定沒有這一欄，照原本的樣子顯示
    let show_pending = if t["showPending"].is_null() { true } else { t["showPending"].as_bool().ok_or(BAD_FORMAT)? };
    let blocks = parse_blocks(&t["blocks"])?;
    let background = parse_background(&t["background"])?;
    let reveal = one_of(&t["reveal"], &["none", "fullscreen", "roll"]).ok_or("請選擇得獎揭曉效果")?;
    let scale = one_of(&t["scale"], &["normal", "large"]).ok_or("請選擇字體大小")?;
    let logo = match t.get("logo") {
        Some(Value::Null) => None,
        logo => {
            let url = logo.and_then(Value::as_str);
            let (_, data) = url.and_then(|s| data_url(s, &["image/png", "image/jpeg", "image/webp", "image/svg+xml"])).ok_or("Logo 只能是 PNG、JPG、WebP 或 SVG 圖片")?;
            if data.len() * 3 / 4 > LOGO_MAX_BYTES {
                return Err("Logo 檔案太大，請小於 200KB".to_owned());
            }
            url.map(str::to_owned)
        }
    };
    Ok(Theme { v: 2, preset, title, subtitle, bg, primary, accent, show_dept, show_pending, blocks, background, reveal, scale, logo })
}

/// 沒調整過的看板
fn default_theme() -> Theme {
    parse(&json!({
        "layout": "both", "bunting": true, "preset": "xmas", "title": "", "subtitle": "", "bg": "#FFF4E3", "primary": "#C8102E", "accent": "#319DA7",
        "showDept": true, "scale": "normal", "logo": null,
    }))
    .expect("預設外觀是合法的")
}

/// 讀資料庫裡存的設定，沒設定或壞掉時用預設。已經刪除的圖片會拿掉
pub fn stored(json: Option<&str>, images: &HashSet<String>) -> Theme {
    let mut t = json.and_then(|s| parse(&serde_json::from_str(s).ok()?).ok()).unwrap_or_else(default_theme);
    t.background = t.background.filter(|b| images.contains(&b.image));
    for w in t.blocks.iter_mut().flat_map(|b| &mut b.widgets) {
        if let Widget::Images { ids, .. } = w {
            ids.retain(|id| images.contains(id));
        }
    }
    t
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 案例與結果由 tests/board-layout.test.ts 產生
    #[test]
    fn 檢查結果跟線上版相同() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../tests/board-theme.json")).unwrap();
        assert!(cases.len() > 10);
        for c in cases {
            let got = match parse(&c["input"]) {
                Ok(theme) => json!({ "theme": theme }),
                Err(message) => json!({ "message": message }),
            };
            assert_eq!(got, c["result"], "{}", c["input"]);
        }
    }

    #[test]
    fn 沒有設定或壞掉時用預設() {
        let default = json!(default_theme());
        assert_eq!(json!(stored(None, &HashSet::new())), default);
        assert_eq!(json!(stored(Some("{壞掉"), &HashSet::new())), default);
    }
}
