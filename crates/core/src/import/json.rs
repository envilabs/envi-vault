//! JSON files from Bitwarden and Proton Pass.

use serde_json::Value;

use super::{Found, Reading};
use crate::item::Given;

const LOCKED: &str = "That export is locked. Export it again without a password.";

fn text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

pub(super) fn read(given: &str, reading: Reading) -> Result<Found, String> {
    let file: Value = serde_json::from_str(given).map_err(|_| "That file is damaged. Export it again.")?;
    if file["encrypted"] == Value::Bool(true) {
        return Err(LOCKED.into());
    }
    if file["vaults"].is_object() {
        return proton(&file, reading);
    }
    if file["items"].is_array() {
        return bitwarden(&file, reading);
    }
    Err("That file isn't one we know. Export a CSV or JSON file from the other app.".into())
}

fn bitwarden(file: &Value, mut reading: Reading) -> Result<Found, String> {
    for item in list(&file["items"]) {
        if !item["deletedDate"].is_null() {
            reading.trashed += 1;
            continue;
        }
        let mut given = Given { name: text(&item["name"]), notes: text(&item["notes"]), ..Given::default() };
        let mut extra: Vec<_> =
            list(&item["fields"]).iter().map(|field| (text(&field["name"]), text(&field["value"]))).collect();
        match item["type"].as_u64() {
            Some(1) => {
                let login = &item["login"];
                reading.codes += usize::from(!text(&login["totp"]).is_empty());
                given.kind = "login".into();
                (given.username, given.password) = (text(&login["username"]), Some(text(&login["password"])));
                given.sites = list(&login["uris"]).iter().map(|uri| text(&uri["uri"])).collect();
            }
            Some(3) => {
                let card = &item["card"];
                let (month, year) = (text(&card["expMonth"]), text(&card["expYear"]));
                given.kind = "card".into();
                given.holder = text(&card["cardholderName"]);
                (given.number, given.code) = (Some(text(&card["number"])), Some(text(&card["code"])));
                given.expiry = if year.is_empty() {
                    month
                } else {
                    format!("{month:0>2}/{}", year.get(year.len().saturating_sub(2)..).unwrap_or(&year))
                };
                if let Some(at) = extra.iter().position(|(name, _)| name == "PIN") {
                    given.pin = Some(extra.remove(at).1);
                }
            }
            Some(4) => {
                let who = &item["identity"];
                let join = |names: &[&str], by: &str| {
                    names
                        .iter()
                        .map(|name| text(&who[*name]))
                        .filter(|part| !part.is_empty())
                        .collect::<Vec<_>>()
                        .join(by)
                };
                given.kind = "contact".into();
                let name = join(&["firstName", "middleName", "lastName"], " ");
                if !name.is_empty() && name != given.name {
                    extra.push(("Name".into(), name));
                }
                (given.phones, given.emails) = (vec![text(&who["phone"])], vec![text(&who["email"])]);
                given.address =
                    join(&["address1", "address2", "address3", "city", "state", "postalCode", "country"], "\n");
                for (name, title) in [
                    ("company", "Company"),
                    ("username", "Username"),
                    ("ssn", "National insurance number"),
                    ("passportNumber", "Passport"),
                    ("licenseNumber", "Licence"),
                ] {
                    extra.push((title.into(), text(&who[name])));
                }
            }
            kind => {
                given.kind = "note".into();
                if kind == Some(5) {
                    extra.extend(
                        ["privateKey", "publicKey", "keyFingerprint"]
                            .map(|name| (name.into(), text(&item["sshKey"][name]))),
                    );
                }
            }
        }
        reading.add(given, extra);
    }
    reading.done()
}

fn proton(file: &Value, mut reading: Reading) -> Result<Found, String> {
    let vaults = file["vaults"].as_object().into_iter().flat_map(|vaults| vaults.values());
    for item in vaults.flat_map(|vault| list(&vault["items"])) {
        // 1 is in use, 2 is in the trash.
        if item["state"] == 2 {
            reading.trashed += 1;
            continue;
        }
        let (data, content) = (&item["data"], &item["data"]["content"]);
        let mut given =
            Given { name: text(&data["metadata"]["name"]), notes: text(&data["metadata"]["note"]), ..Given::default() };
        let mut extra = vec![];
        for field in list(&data["extraFields"]) {
            if field["type"] == "totp" {
                reading.codes += 1;
            } else {
                extra.push((text(&field["fieldName"]), text(&field["data"]["content"])));
            }
        }
        match data["type"].as_str() {
            Some("login") => {
                reading.codes += usize::from(!text(&content["totpUri"]).is_empty());
                let (user, email) = (text(&content["itemUsername"]), text(&content["itemEmail"]));
                given.kind = "login".into();
                given.password = Some(text(&content["password"]));
                given.sites = list(&content["urls"]).iter().map(text).collect();
                if user.is_empty() {
                    given.username = email;
                } else {
                    given.username = user;
                    extra.push(("Email".into(), email));
                }
            }
            Some("creditCard") => {
                given.kind = "card".into();
                given.holder = text(&content["cardholderName"]);
                given.number = Some(text(&content["number"]));
                (given.code, given.pin) = (Some(text(&content["verificationNumber"])), Some(text(&content["pin"])));
                // "2027-05" or "052027".
                let date: String = text(&content["expirationDate"]);
                given.expiry = match date.split_once('-') {
                    Some((year, month)) => format!("{month}/{}", year.get(2..).unwrap_or(year)),
                    None if date.len() == 6 => format!("{}/{}", &date[..2], &date[4..]),
                    None => date,
                };
            }
            Some("identity") => {
                given.kind = "contact".into();
                (given.phones, given.emails) = (vec![text(&content["phoneNumber"])], vec![text(&content["email"])]);
                given.birthday = text(&content["birthdate"]);
                let parts = ["streetAddress", "city", "stateOrProvince", "zipOrPostalCode", "countryOrRegion"];
                given.address = parts
                    .map(|name| text(&content[name]))
                    .into_iter()
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                let used = ["phoneNumber", "email", "birthdate"];
                let rest = content
                    .as_object()
                    .into_iter()
                    .flatten()
                    .filter(|(name, _)| !parts.contains(&name.as_str()) && !used.contains(&name.as_str()));
                extra.extend(rest.map(|(name, value)| (name.clone(), text(value))));
            }
            _ => {
                given.kind = "note".into();
                extra.push(("Alias".into(), text(&item["aliasEmail"])));
            }
        }
        reading.add(given, extra);
    }
    reading.done()
}
