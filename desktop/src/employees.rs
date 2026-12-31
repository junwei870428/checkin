//! 員工資料，對應 src/worker/routes/employees.ts

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::Json;
use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::ApiError;
use crate::request::{js_len, new_id, Body, Cx};

const PAGE_SIZE: i64 = 300;
const IMPORT_MAX_ROWS: usize = 5000;
const FILE_NAME_MAX: usize = 255;

/// 欄位、畫面上的名稱、字數上限
type Field = (&'static str, &'static str, usize);
const EMP_NO: Field = ("empNo", "工號", 64);
const NAME: Field = ("name", "姓名", 64);
const DEPT: Field = ("dept", "部門", 100);
const PLANT: Field = ("plant", "廠別", 64);
const FIELDS: [Field; 4] = [EMP_NO, NAME, DEPT, PLANT];

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub emp_no: String,
    pub name: String,
    pub dept: String,
    pub plant: String,
}

impl Person {
    pub fn label(&self) -> String {
        format!("{}（{}）", self.name, self.emp_no)
    }

    pub fn from_row(r: &rusqlite::Row) -> rusqlite::Result<Self> {
        Ok(Person { emp_no: r.get("emp_no")?, name: r.get("name")?, dept: r.get("dept")?, plant: r.get("plant")? })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Employee {
    #[serde(flatten)]
    person: Person,
    active: bool,
    updated_at: i64,
}

fn employee(r: &rusqlite::Row) -> rusqlite::Result<Employee> {
    Ok(Employee { person: Person::from_row(r)?, active: r.get("active")?, updated_at: r.get("updated_at")? })
}

/// 讀出欄位並去掉前後空白，沒給的當成空白；不是文字時回傳 None
fn read_fields(o: &Map<String, Value>, fields: &[Field]) -> Option<Vec<String>> {
    fields
        .iter()
        .map(|(key, ..)| match o.get(*key) {
            Some(Value::String(s)) => Some(s.trim().to_owned()),
            None | Some(Value::Null) => Some(String::new()),
            _ => None,
        })
        .collect()
}

fn field_errors(values: &[String], fields: &[Field]) -> Vec<String> {
    values
        .iter()
        .zip(fields)
        .filter_map(|(v, (_, label, max))| {
            if v.is_empty() {
                Some(format!("{label}空白"))
            } else {
                (js_len(v) > *max).then(|| format!("{label}超過 {max} 字"))
            }
        })
        .collect()
}

fn parse_fields(b: &Value, fields: &[Field]) -> Result<Vec<String>, ApiError> {
    let values = b.as_object().and_then(|o| read_fields(o, fields)).ok_or_else(|| ApiError::bad("員工資料格式不正確"))?;
    let errors = field_errors(&values, fields);
    if errors.is_empty() {
        Ok(values)
    } else {
        Err(ApiError::bad(errors.join("、")))
    }
}

fn person(values: Vec<String>) -> Person {
    let [emp_no, name, dept, plant] = <[String; 4]>::try_from(values).expect("四個欄位");
    Person { emp_no, name, dept, plant }
}

pub async fn list(cx: Cx, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    let get = |k: &str| q.get(k).map_or("", String::as_str);
    let keyword = get("q").trim();
    let page: i64 = q.get("page").map_or(Ok(1), |p| p.parse()).unwrap_or(0);
    if js_len(keyword) > 64 || page < 1 {
        return Err(ApiError::bad("查詢條件格式不正確"));
    }
    let mut conds = vec![];
    let mut binds: Vec<Sql> = vec![];
    if !["1", "true"].contains(&get("includeInactive")) {
        conds.push("active = 1");
    }
    if !keyword.is_empty() {
        let escaped = keyword.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        conds.push(r"(emp_no LIKE ? ESCAPE '\' OR name LIKE ? ESCAPE '\' OR dept LIKE ? ESCAPE '\' OR plant LIKE ? ESCAPE '\')");
        binds = vec![format!("%{escaped}%").into(); 4];
    }
    let filter = if conds.is_empty() { "1".to_owned() } else { conds.join(" AND ") };
    cx.read(|c| {
        let page_binds = [binds.clone(), vec![PAGE_SIZE.into(), ((page - 1) * PAGE_SIZE).into()]].concat();
        let rows = c
            .prepare(&format!("SELECT emp_no, name, dept, plant, active, updated_at FROM employees WHERE {filter} ORDER BY emp_no LIMIT ? OFFSET ?"))?
            .query_map(params_from_iter(page_binds), employee)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let (n, active, matched): (i64, i64, i64) = c.query_row(
            &format!("SELECT COUNT(*), COALESCE(SUM(active), 0), COALESCE(SUM(CASE WHEN {filter} THEN 1 ELSE 0 END), 0) FROM employees"),
            params_from_iter(binds),
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        Ok(Json(json!({ "rows": rows, "total": matched, "activeCount": active, "inactiveCount": n - active })))
    })
}

pub async fn create(cx: Cx, Body(b): Body) -> Result<(StatusCode, Json<Employee>), ApiError> {
    let person = person(parse_fields(&b, &FIELDS)?);
    cx.tx(|c| {
        let exists: Option<bool> = c.query_row("SELECT active FROM employees WHERE emp_no = ?", [&person.emp_no], |r| r.get(0)).optional()?;
        if let Some(active) = exists {
            return Err(ApiError::conflict(
                "emp_no_taken",
                if active { "這個工號已存在" } else { "這個工號已存在，但目前是停用狀態。請打開「顯示停用人員」找到這位員工，再按「啟用」" },
            ));
        }
        c.execute(
            "INSERT INTO employees (emp_no, name, dept, plant, active, updated_at) VALUES (?, ?, ?, ?, 1, ?)",
            (&person.emp_no, &person.name, &person.dept, &person.plant, cx.now),
        )?;
        cx.audit(c, "employee_create", &person.label(), None)?;
        Ok((StatusCode::CREATED, Json(Employee { person: person.clone(), active: true, updated_at: cx.now })))
    })
}

pub async fn update(cx: Cx, Path(emp_no): Path<String>, Body(b): Body) -> Result<Json<Employee>, ApiError> {
    let present: Vec<Field> = [NAME, DEPT, PLANT].into_iter().filter(|(k, ..)| b.get(k).is_some()).collect();
    let values = parse_fields(&b, &present)?;
    let active = match b.get("active") {
        None => None,
        Some(v) => Some(v.as_bool().ok_or_else(|| ApiError::bad("請指定停用或啟用"))?),
    };
    if present.is_empty() && active.is_none() {
        return Err(ApiError::bad("沒有要修改的資料"));
    }
    let value = |f: Field| present.iter().position(|p| p.0 == f.0).map(|i| values[i].as_str());
    cx.tx(|c| {
        let e = c
            .query_row(
                "UPDATE employees SET name = COALESCE(?, name), dept = COALESCE(?, dept), plant = COALESCE(?, plant), active = COALESCE(?, active), updated_at = ?
                  WHERE emp_no = ? RETURNING *",
                (value(NAME), value(DEPT), value(PLANT), active, cx.now, &emp_no),
                employee,
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found("找不到這位員工"))?;
        if !present.is_empty() {
            cx.audit(c, "employee_update", &e.person.label(), None)?;
        }
        if let Some(on) = active {
            cx.audit(c, if on { "employee_enable" } else { "employee_disable" }, &e.person.label(), None)?;
        }
        Ok(Json(e))
    })
}

pub async fn import_logs(cx: Cx) -> Result<Json<Vec<Value>>, ApiError> {
    cx.read(|c| {
        let logs = c
            .prepare(
                "SELECT l.id, l.created_at, l.file_name, l.added, l.updated, l.deactivated, COALESCE(u.name, '') AS user_name
                   FROM import_logs l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 20",
            )?
            .query_map([], |r| {
                Ok(json!({
                    "id": r.get::<_, String>("id")?, "createdAt": r.get::<_, i64>("created_at")?, "userName": r.get::<_, String>("user_name")?,
                    "fileName": r.get::<_, String>("file_name")?, "added": r.get::<_, i64>("added")?, "updated": r.get::<_, i64>("updated")?,
                    "deactivated": r.get::<_, i64>("deactivated")?,
                }))
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Json(logs))
    })
}

struct ImportRow {
    /// Excel 的列號
    r: i64,
    person: Person,
}

fn parse_import(b: &Value) -> Result<(String, Vec<ImportRow>), ApiError> {
    let file_name = b["fileName"].as_str().unwrap_or("").trim();
    if file_name.is_empty() || js_len(file_name) > FILE_NAME_MAX {
        return Err(ApiError::bad("檔名格式不正確"));
    }
    let wrong = || ApiError::bad("匯入資料格式不正確");
    let raw = b["rows"].as_array().ok_or_else(wrong)?;
    if raw.is_empty() {
        return Err(ApiError::bad("檔案裡沒有員工資料"));
    }
    if raw.len() > IMPORT_MAX_ROWS {
        return Err(ApiError::bad(format!("一次最多匯入 {IMPORT_MAX_ROWS} 列")));
    }
    let rows = raw
        .iter()
        .map(|x| {
            let r = x["r"].as_i64().filter(|r| *r >= 1)?;
            Some(ImportRow { r, person: person(read_fields(x.as_object()?, &FIELDS)?) })
        })
        .collect::<Option<_>>()
        .ok_or_else(wrong)?;
    Ok((file_name.to_owned(), rows))
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum RowStatus {
    New,
    Same,
    Update { prev: Value },
    Error { errors: Vec<String> },
}

#[derive(Serialize)]
struct PreviewRow {
    r: i64,
    #[serde(flatten)]
    person: Person,
    #[serde(flatten)]
    status: RowStatus,
}

#[derive(Default, Serialize)]
struct Counts {
    new: usize,
    update: usize,
    same: usize,
    error: usize,
    deactivate: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    rows: Vec<PreviewRow>,
    /// 檔案裡沒有的在職員工，匯入後停用
    deactivate: Vec<Person>,
    counts: Counts,
    active_count: usize,
}

fn classify(c: &Connection, rows: Vec<ImportRow>) -> Result<ImportPreview, ApiError> {
    let existing = c
        .prepare("SELECT emp_no, name, dept, plant, active FROM employees")?
        .query_map([], |r| Ok((Person::from_row(r)?, r.get("active")?)))?
        .collect::<rusqlite::Result<Vec<(Person, bool)>>>()?;
    let by_no: HashMap<&str, &(Person, bool)> = existing.iter().map(|e| (e.0.emp_no.as_str(), e)).collect();
    let mut first_row: HashMap<String, i64> = HashMap::new();
    let mut counts = Counts::default();
    let rows: Vec<PreviewRow> = rows
        .into_iter()
        .map(|ImportRow { r, person: p }| {
            let values = [&p.emp_no, &p.name, &p.dept, &p.plant].map(Clone::clone);
            let mut errors = field_errors(&values, &FIELDS);
            if !p.emp_no.is_empty() {
                match first_row.get(&p.emp_no) {
                    Some(first) => errors.push(format!("工號與第 {first} 列重複")),
                    None => {
                        first_row.insert(p.emp_no.clone(), r);
                    }
                }
            }
            let status = match by_no.get(p.emp_no.as_str()) {
                _ if !errors.is_empty() => RowStatus::Error { errors },
                None => RowStatus::New,
                Some((old, true)) if *old == p => RowStatus::Same,
                Some((old, active)) => RowStatus::Update { prev: json!({ "name": old.name, "dept": old.dept, "plant": old.plant, "active": active }) },
            };
            *match status {
                RowStatus::New => &mut counts.new,
                RowStatus::Same => &mut counts.same,
                RowStatus::Update { .. } => &mut counts.update,
                RowStatus::Error { .. } => &mut counts.error,
            } += 1;
            PreviewRow { r, person: p, status }
        })
        .collect();
    let listed: HashSet<&str> = first_row.keys().map(String::as_str).collect();
    let deactivate: Vec<Person> = existing.iter().filter(|(p, active)| *active && !listed.contains(p.emp_no.as_str())).map(|(p, _)| p.clone()).collect();
    counts.deactivate = deactivate.len();
    Ok(ImportPreview { rows, deactivate, counts, active_count: existing.iter().filter(|e| e.1).count() })
}

pub async fn import_preview(cx: Cx, Body(b): Body) -> Result<Json<ImportPreview>, ApiError> {
    let (_, rows) = parse_import(&b)?;
    cx.read(|c| Ok(Json(classify(c, rows)?)))
}

pub async fn import_commit(cx: Cx, Body(b): Body) -> Result<Json<Value>, ApiError> {
    let (file_name, rows) = parse_import(&b)?;
    cx.tx(|c| {
        let p = classify(c, rows)?;
        if p.counts.error > 0 {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_rows", format!("有 {} 列資料有問題，請修正 Excel 後重新匯入", p.counts.error)));
        }
        let mut upsert = c.prepare(
            "INSERT INTO employees (emp_no, name, dept, plant, active, updated_at) VALUES (?, ?, ?, ?, 1, ?)
             ON CONFLICT(emp_no) DO UPDATE SET name = excluded.name, dept = excluded.dept, plant = excluded.plant, active = 1, updated_at = excluded.updated_at",
        )?;
        for x in p.rows.iter().filter(|x| matches!(x.status, RowStatus::New | RowStatus::Update { .. })) {
            upsert.execute((&x.person.emp_no, &x.person.name, &x.person.dept, &x.person.plant, cx.now))?;
        }
        let mut disable = c.prepare("UPDATE employees SET active = 0, updated_at = ? WHERE emp_no = ?")?;
        for x in &p.deactivate {
            disable.execute((cx.now, &x.emp_no))?;
        }
        let (added, updated, deactivated) = (p.counts.new, p.counts.update, p.counts.deactivate);
        c.execute(
            "INSERT INTO import_logs (id, created_at, user_id, file_name, added, updated, deactivated) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (new_id(c)?, cx.now, &cx.actor_id, file_name, added, updated, deactivated),
        )?;
        Ok(Json(json!({ "added": added, "updated": updated, "deactivated": deactivated })))
    })
}
