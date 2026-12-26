//! CSV files. Every app names its columns differently, but there are only a few names for each thing.

use super::{Found, Reading};
use crate::item::Given;

const NAME: &[&str] = &["name", "title", "account"];
const SITE: &[&str] = &["url", "loginuri", "website", "urls", "uri", "hostname"];
const USER: &[&str] = &["username", "loginusername", "loginname", "login", "user", "email"];
const PASSWORD: &[&str] = &["password", "loginpassword", "pass"];
const NOTES: &[&str] = &["notes", "note", "extra", "comments", "comment"];
const CODES: &[&str] = &["totp", "otpauth", "otp", "logintotp", "otpurl", "otpsecret"];
const HOLDER: &[&str] = &["cardholdername"];
const NUMBER: &[&str] = &["cardnumber"];
const EXPIRY: &[&str] = &["expirydate"];
const CODE: &[&str] = &["cvc"];
/// Columns that say something about the other app, not about the item.
const NOISE: &[&str] = &[
    "fav",
    "favorite",
    "favourite",
    "grouping",
    "folder",
    "group",
    "tags",
    "type",
    "archived",
    "vault",
    "httprealm",
    "formactionorigin",
    "guid",
    "timecreated",
    "timelastused",
    "timepasswordchanged",
    "createtime",
    "modifytime",
    "category",
    "reprompt",
    "icon",
    "lastmodified",
    "created",
    "id",
];

pub(super) fn read(text: &str, mut reading: Reading) -> Result<Found, String> {
    let unknown = "That file isn't one we know. Export a CSV or JSON file from the other app.";
    let mut file = ::csv::ReaderBuilder::new().flexible(true).from_reader(text.as_bytes());
    let plain =
        |title: &str| title.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase();
    let titles: Vec<_> = file.headers().map_err(|_| unknown)?.iter().map(str::to_owned).collect();
    let names: Vec<_> = titles.iter().map(|title| plain(title)).collect();
    if !names.iter().any(|name| PASSWORD.contains(&name.as_str()) || NUMBER.contains(&name.as_str())) {
        return Err(unknown.into());
    }
    let known = [NAME, SITE, USER, PASSWORD, NOTES, CODES, HOLDER, NUMBER, EXPIRY, CODE, NOISE];
    for row in file.records() {
        let row = row.map_err(|_| unknown)?;
        let first = |of: &[&str]| {
            let cell = |wanted: &&str| {
                names
                    .iter()
                    .position(|name| name == wanted)
                    .and_then(|at| row.get(at))
                    .filter(|value| !value.is_empty())
            };
            of.iter().find_map(cell).unwrap_or_default().to_owned()
        };
        // Dashlane numbers its extra user names, and others add columns of their own.
        let extra = names.iter().zip(&titles).zip(row.iter());
        let extra = extra.filter(|((name, _), _)| !known.iter().any(|columns| columns.contains(&name.as_str())));
        let mut extra: Vec<_> = extra.map(|((_, title), value)| (title.clone(), value.to_owned())).collect();
        reading.codes += usize::from(!first(CODES).is_empty());
        let (site, username, password, number) = (first(SITE), first(USER), first(PASSWORD), first(NUMBER));
        let mut given = Given { name: first(NAME), notes: first(NOTES), ..Given::default() };
        // LastPass writes its notes as logins for the site "http://sn".
        if !number.is_empty() {
            given.kind = "card".into();
            (given.holder, given.expiry) = (first(HOLDER), first(EXPIRY));
            (given.number, given.code) = (Some(number), Some(first(CODE)));
        } else if site == "http://sn" || (site.is_empty() && username.is_empty() && password.is_empty()) {
            if given.notes.is_empty() && extra.iter().all(|(_, value)| value.is_empty()) {
                continue;
            }
            given.kind = "note".into();
        } else {
            given.kind = "login".into();
            // Proton Pass has both.
            let email = names.iter().position(|name| name == "email").and_then(|at| row.get(at)).unwrap_or_default();
            if email != username {
                extra.push(("Email".into(), email.into()));
            }
            (given.username, given.password) = (username, Some(password));
            given.sites = site.split(',').map(str::to_owned).collect();
        }
        reading.add(given, extra);
    }
    reading.done()
}
