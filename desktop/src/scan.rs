//! 刷卡能不能通過的規則，對應 src/worker/scan.ts 的 decideScan。只看傳進來的資料，不碰資料庫

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::employees::Person;
use crate::events::{GiftMode, Phase};
use crate::scope::Scope;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrizeRef {
    pub no: i64,
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Previous {
    pub scanned_at: i64,
    pub by_account: String,
    pub by_holder: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveScan {
    pub station_id: String,
    pub station_kind: StationKind,
    pub rehearsal: bool,
    #[serde(flatten)]
    pub previous: Previous,
    /// 領到的獎項編號
    pub prize_no: Option<i64>,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StationKind {
    Checkin,
    Gift,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventTimes {
    pub start_at: i64,
    pub end_at: i64,
    pub rehearsal: bool,
    pub scope: Scope,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Station {
    pub id: String,
    pub kind: StationKind,
    pub require_checkin: bool,
    pub gift_mode: GiftMode,
    pub gift_quantity: Option<i64>,
}

impl Station {
    /// 紀念品最多發幾份
    pub fn quota(&self) -> Option<i64> {
        self.gift_quantity.filter(|_| self.kind == StationKind::Gift && self.gift_mode == GiftMode::Souvenir)
    }
}

/// 現場抽的關卡才有：刷卡時輸入的編號查到的資料
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draw {
    /// 輸入的編號對應的獎項，沒有這一項時是 None
    pub requested: Option<PrizeRef>,
    /// 這一項目前的有效領取紀錄是不是演練（可能正式、演練各一筆）
    pub claimed_in: Vec<bool>,
    /// 這位員工是不是其他「事先指定」關卡的得獎人
    pub preset_winner: bool,
    /// 這位員工在這個關卡已領到的獎項名稱，依編號查
    pub names: HashMap<i64, String>,
}

/// 目前的有效紀錄數，正式、演練分開算
#[derive(Deserialize)]
pub struct Issued {
    pub formal: i64,
    pub rehearsal: i64,
}

#[derive(Deserialize)]
pub struct Employee {
    #[serde(flatten)]
    pub person: Person,
    pub active: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub event: EventTimes,
    pub station: Station,
    /// 這位員工在這個「事先指定」獎項關卡得到的獎項
    pub prize: Option<PrizeRef>,
    pub draw: Option<Draw>,
    pub issued: Issued,
    pub employee: Option<Employee>,
    pub is_member: bool,
    pub is_adhoc: bool,
    pub active_scans: Vec<ActiveScan>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Ended,
    NotStarted,
    NotFound,
    Inactive,
    OutOfScope,
    NeedCheckin,
    NotWinner,
    SoldOut,
    NoSuchPrize,
    PrizeTaken,
    AlreadyWon,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Decision {
    Reject { reason: Reason, rehearsal: bool, employee: Option<Person>, prize: Option<PrizeRef> },
    Dup { rehearsal: bool, employee: Person, previous: Previous, prize: Option<PrizeRef> },
    Insert { rehearsal: bool, employee: Person, prize: Option<PrizeRef> },
}

/// now 是刷卡的時間，received_at 是收到的時間。allow_ended：後台補登，活動結束後仍可寫入
pub fn decide(s: Snapshot, now: i64, received_at: i64, allow_ended: bool) -> Decision {
    let refuse = |reason, rehearsal| Decision::Reject { reason, rehearsal, employee: None, prize: None };
    let phase = Phase::at(s.event.start_at, s.event.end_at, s.event.rehearsal, now);
    if phase == Phase::Ended && !allow_ended {
        return refuse(Reason::Ended, false);
    }
    if phase == Phase::NotStarted && received_at < s.event.start_at {
        return refuse(Reason::NotStarted, false);
    }
    let rehearsal = matches!(phase, Phase::NotStarted | Phase::Rehearsal);

    let Some(Employee { person: employee, active }) = s.employee else { return refuse(Reason::NotFound, rehearsal) };
    let in_scope = s.event.scope.allows(&employee, s.is_member, s.is_adhoc);
    let reject = |reason, employee| Decision::Reject { reason, rehearsal, employee: Some(employee), prize: None };
    if active != 1 {
        return reject(Reason::Inactive, employee);
    }
    if !in_scope {
        return reject(Reason::OutOfScope, employee);
    }

    let gift = s.station.kind == StationKind::Gift;
    let draw = s.draw.filter(|_| gift && s.station.gift_mode == GiftMode::Draw);
    let prize = s.prize.filter(|_| gift && s.station.gift_mode != GiftMode::Souvenir);
    let mine: Vec<ActiveScan> = s.active_scans.into_iter().filter(|x| x.rehearsal == rehearsal).collect();
    if let Some(prev) = mine.iter().find(|x| x.station_id == s.station.id) {
        let prize = match draw {
            Some(d) => prev.prize_no.map(|no| PrizeRef { no, name: d.names.get(&no).cloned().unwrap_or_default() }),
            None => prize,
        };
        return Decision::Dup { rehearsal, employee, previous: prev.previous.clone(), prize };
    }

    if gift && s.station.require_checkin && !mine.iter().any(|x| x.station_kind == StationKind::Checkin) {
        return reject(Reason::NeedCheckin, employee);
    }
    let won = mine.iter().any(|x| x.prize_no.is_some());
    if let Some(d) = draw {
        let Some(prize) = d.requested else { return reject(Reason::NoSuchPrize, employee) };
        if d.preset_winner || won {
            return reject(Reason::AlreadyWon, employee);
        }
        if d.claimed_in.contains(&rehearsal) {
            return Decision::Reject { reason: Reason::PrizeTaken, rehearsal, employee: Some(employee), prize: Some(prize) };
        }
        return Decision::Insert { rehearsal, employee, prize: Some(prize) };
    }
    if gift && s.station.gift_mode != GiftMode::Souvenir && prize.is_none() {
        return reject(Reason::NotWinner, employee);
    }
    if prize.is_some() && won {
        return reject(Reason::AlreadyWon, employee);
    }
    let issued = if rehearsal { s.issued.rehearsal } else { s.issued.formal };
    if s.station.quota().is_some_and(|q| issued >= q) {
        return reject(Reason::SoldOut, employee);
    }
    Decision::Insert { rehearsal, employee, prize }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        snapshot: Snapshot,
        now: i64,
        received_at: i64,
        allow_ended: bool,
        result: Value,
    }

    /// 線上版沒有值的欄位會省略，這裡是 null
    fn without_nulls(mut v: Value) -> Value {
        v.as_object_mut().unwrap().retain(|_, x| !x.is_null());
        v
    }

    /// 案例與結果由 tests/p4-scan.test.ts 產生
    #[test]
    fn 判斷結果跟線上版相同() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../tests/decide-scan.json")).unwrap();
        assert!(cases.len() > 40);
        for (i, c) in cases.into_iter().enumerate() {
            let got = serde_json::to_value(decide(c.snapshot, c.now, c.received_at, c.allow_ended)).unwrap();
            assert_eq!(without_nulls(got), without_nulls(c.result), "第 {i} 筆");
        }
    }
}
