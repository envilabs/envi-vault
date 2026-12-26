//! 1Password's own export, a .1pux file. It is a zip with one JSON file that matters.

use serde_json::Value;

use super::{Found, Reading};
use crate::item::Given;

const CARD: &str = "002";
const IDENTITY: &str = "004";
const WALLET: &str = "115";

/// A field's value is wrapped in its kind, such as `{"concealed": "secret"}`.
fn value(field: &Value) -> (String, String) {
    let Some((kind, value)) = field["value"].as_object().and_then(|o| o.iter().next()) else {
        return Default::default();
    };
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Number(number) if kind == "monthYear" => {
            let packed = number.as_u64().unwrap_or(0);
            format!("{:02}/{:02}", packed % 100, packed / 100 % 100)
        }
        // Seconds since 1970, at noon.
        Value::Number(number) if kind == "date" => day(number.as_i64().unwrap_or(0)),
        Value::Number(number) => number.to_string(),
        Value::Object(object) if kind == "email" => {
            object.get("email_address").and_then(Value::as_str).unwrap_or_default().into()
        }
        Value::Object(object) => {
            let order = ["street", "city", "state", "zip", "country"];
            order
                .iter()
                .filter_map(|name| object.get(*name)?.as_str())
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join("\n")
        }
        _ => String::new(),
    };
    (kind.clone(), text)
}

/// The date of a day counted from 1970 (Howard Hinnant's `civil_from_days`).
fn day(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400) + 719_468;
    let (era, of_era) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let shifted = (5 * of_year + 2) / 153;
    let (date, month) = (of_year - (153 * shifted + 2) / 5 + 1, if shifted < 10 { shifted + 3 } else { shifted - 9 });
    format!("{:04}-{month:02}-{date:02}", year + era * 400 + i64::from(month <= 2))
}

pub(super) fn read(text: &str, mut reading: Reading) -> Result<Found, String> {
    let file: Value = serde_json::from_str(text).map_err(|_| "That file is damaged. Export it again.")?;
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let string = |value: &Value| value.as_str().unwrap_or_default().to_owned();
    let vaults = list(&file["accounts"]).into_iter().flat_map(|account| list(&account["vaults"]));
    for item in vaults.flat_map(|vault| list(&vault["items"])) {
        if item["state"] == "trashed" || item["trashed"] == true {
            reading.trashed += 1;
            continue;
        }
        let (details, overview) = (&item["details"], &item["overview"]);
        let mut given =
            Given { name: string(&overview["title"]), notes: string(&details["notesPlain"]), ..Given::default() };
        let kind = item["categoryUuid"].as_str().unwrap_or_default();
        let mut extra = vec![];
        for section in list(&details["sections"]) {
            for field in list(&section["fields"]) {
                let (id, title) = (string(&field["id"]), string(&field["title"]));
                let (field_kind, value) = value(&field);
                if value.is_empty() {
                    continue;
                }
                match (kind, id.as_str(), field_kind.as_str()) {
                    (_, _, "totp") => reading.codes += 1,
                    (CARD, "cardholder", _) => given.holder = value,
                    (CARD, "ccnum", _) => given.number = Some(value),
                    (CARD, "cvv", _) => given.code = Some(value),
                    (CARD, "expiry", _) => given.expiry = value,
                    (CARD, "pin", _) => given.pin = Some(value),
                    (WALLET, "recoveryPhrase", _) => given.words = Some(value),
                    (WALLET, "walletAddress", _) => given.addresses.push(value),
                    (IDENTITY, _, "phone") => given.phones.push(value),
                    (IDENTITY, _, "email") => given.emails.push(value),
                    (IDENTITY, _, "address") if given.address.is_empty() => given.address = value,
                    (IDENTITY, "birthdate", _) => given.birthday = value,
                    _ => extra.push((if title.is_empty() { id } else { title }, value)),
                }
            }
        }
        given.kind = match kind {
            CARD => "card",
            IDENTITY => "contact",
            // A wallet without its phrase is only a note.
            WALLET if given.words.is_some() => "phrase",
            _ => "note",
        }
        .into();
        if given.kind == "note" {
            extra.extend(std::mem::take(&mut given.addresses).into_iter().map(|address| ("Address".into(), address)));
        }
        for field in list(&details["loginFields"]) {
            match field["designation"].as_str() {
                Some("username") => given.username = string(&field["value"]),
                Some("password") => given.password = Some(string(&field["value"])),
                // Buttons and boxes from the sign-in page.
                _ => {}
            }
        }
        if given.password.is_none() && !string(&details["password"]).is_empty() {
            given.password = Some(string(&details["password"]));
        }
        if given.kind == "note" && (given.password.is_some() || !given.username.is_empty()) {
            given.kind = "login".into();
            let urls = list(&overview["urls"]).iter().map(|url| string(&url["url"])).collect::<Vec<_>>();
            given.sites = if urls.is_empty() { vec![string(&overview["url"])] } else { urls };
        }
        reading.add(given, extra);
    }
    reading.done()
}

#[cfg(test)]
mod tests {
    #[test]
    fn days_become_dates() {
        assert_eq!(
            [0, 951_825_600, -86_400, 1_798_113_600].map(super::day),
            ["1970-01-01", "2000-02-29", "1969-12-31", "2026-12-24"]
        );
    }
}
