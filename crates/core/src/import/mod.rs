//! Reads what other password managers export: Bitwarden, 1Password and Proton Pass files, any CSV with a password
//! column (Chrome, Edge, Firefox, Safari, LastPass, Dashlane, NordPass, KeePass), and contacts from a phone.

mod csv;
mod json;
mod one_password;
mod vcard;

use std::collections::HashSet;
use std::io::{Cursor, Read};

use serde::Serialize;

use crate::item::{Body, Given, Item, Words};
use crate::keys::PhraseKey;
use crate::store::{Store, StoreError};

/// No export comes near this. A file made to grow when it is unpacked does.
const LARGEST: u64 = 60 * 1024 * 1024;

pub struct Draft {
    pub item: Item,
    pub words: Option<Words>,
}

/// What a file holds, waiting for the person to say yes.
#[derive(Default)]
pub struct Found {
    pub drafts: Vec<Draft>,
    /// What was left out, and why.
    pub notes: Vec<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Counts {
    pub login: usize,
    pub note: usize,
    pub card: usize,
    pub phrase: usize,
    pub contact: usize,
}

/// Collects items while a file is read.
#[derive(Default)]
struct Reading {
    found: Found,
    codes: usize,
    trashed: usize,
    failed: usize,
    now: u64,
}

impl Reading {
    /// Takes what an export says and keeps all of it. What has no place of its own goes to the notes.
    fn add(&mut self, mut given: Given, extra: Vec<(String, String)>) {
        let mut notes = vec![given.notes.trim().to_owned()];
        // Other apps keep addresses of phone apps too.
        let sites = std::mem::take(&mut given.sites);
        for text in sites.iter().filter(|s| !s.trim().is_empty()) {
            match crate::item::site(text) {
                Some(site) if !given.sites.contains(&site) => given.sites.push(site),
                Some(_) => {}
                None => {
                    if given.name.trim().is_empty() {
                        given.name = text.rsplit('@').next().unwrap_or(text).trim_matches('/').into();
                    }
                    notes.push(format!("Address: {text}"));
                }
            }
        }
        notes.extend(
            extra
                .into_iter()
                .filter(|(_, value)| !value.trim().is_empty())
                .map(|(name, value)| format!("{name}: {}", value.trim())),
        );
        given.notes = notes.into_iter().filter(|note| !note.is_empty()).collect::<Vec<_>>().join("\n");
        if given.name.trim().is_empty() && given.username.is_empty() && given.sites.is_empty() && given.kind == "login"
        {
            given.name = "Imported password".into();
        }
        let words = given.new_words();
        let sealed = words.as_ref().map(|words| (String::new(), words.words.split_whitespace().count()));
        match Item::from_given(&given, None, sealed, self.now) {
            Ok(item) => self.found.drafts.push(Draft { item, words }),
            Err(_) => self.failed += 1,
        }
    }

    fn done(self) -> Result<Found, String> {
        let Self { mut found, codes, trashed, failed, .. } = self;
        let mut note = |count: usize, one: &str, many: &str| {
            if count > 0 {
                found.notes.push(if count == 1 { format!("1 {one}") } else { format!("{count} {many}") });
            }
        };
        note(
            codes,
            "two-step setup key was left out. Envi Authenticator can keep it.",
            "two-step setup keys were left out. Envi Authenticator can keep them.",
        );
        note(trashed, "item in the other app's trash was left out.", "items in the other app's trash were left out.");
        note(
            failed,
            "item was empty or too long, and was left out.",
            "items were empty or too long, and were left out.",
        );
        if found.drafts.is_empty() { Err("There is nothing to import in that file.".into()) } else { Ok(found) }
    }
}

/// Reads an export. The error says what to do instead.
pub fn read_file(bytes: &[u8], now: u64) -> Result<Found, String> {
    let reading = Reading { now, ..Reading::default() };
    if bytes.starts_with(b"PK\x03\x04") {
        return read_zip(bytes, reading);
    }
    if bytes.starts_with(&[0x03, 0xd9, 0xa2, 0x9a]) {
        return Err("That's a KeePass database. Export it from KeePass as a CSV file first.".into());
    }
    if bytes.starts_with(b"-----BEGIN PGP") {
        return Err("That export is locked. Export it again without a password.".into());
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "That file can't be read. Export a CSV or JSON file from the other app.")?;
    let text = text.trim_start_matches('\u{feff}').trim_start();
    if text.starts_with('{') || text.starts_with('[') {
        return json::read(text, reading);
    }
    if text.get(..11).is_some_and(|s| s.eq_ignore_ascii_case("BEGIN:VCARD")) {
        return vcard::read(text, reading);
    }
    csv::read(text, reading)
}

fn read_zip(bytes: &[u8], reading: Reading) -> Result<Found, String> {
    let unknown = || "That zip file isn't an export from 1Password or Proton Pass.".to_owned();
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| unknown())?;
    let named = |end: &str| zip.file_names().find(|name| name.ends_with(end)).map(str::to_owned);
    if named("data.pgp").is_some() {
        return Err("That export is locked. Export it again without a password.".into());
    }
    let one_password = named("export.data");
    let name = one_password.clone().or_else(|| named("data.json")).ok_or_else(unknown)?;
    let mut text = zeroize::Zeroizing::new(String::new());
    let file = zip.by_name(&name).map_err(|_| unknown())?;
    file.take(LARGEST).read_to_string(&mut text).map_err(|_| unknown())?;
    if one_password.is_some() { one_password::read(&text, reading) } else { json::read(&text, reading) }
}

/// The same thing twice, as far as the person is concerned.
fn same(one: &Item, other: &Item) -> bool {
    match (&one.body, &other.body) {
        (
            Body::Login { username, password, sites, .. },
            Body::Login { username: other_username, password: other_password, sites: other_sites, .. },
        ) => {
            username == other_username
                && password == other_password
                && sites.first().map(|site| crate::item::host(site))
                    == other_sites.first().map(|site| crate::item::host(site))
        }
        (Body::Card { number, .. }, Body::Card { number: other_number, .. }) if !number.is_empty() => {
            number == other_number
        }
        _ => one == other,
    }
}

impl Found {
    pub fn counts(&self) -> Counts {
        let mut counts = Counts::default();
        for draft in &self.drafts {
            *match draft.item.kind() {
                "login" => &mut counts.login,
                "card" => &mut counts.card,
                "phrase" => &mut counts.phrase,
                "contact" => &mut counts.contact,
                _ => &mut counts.note,
            } += 1;
        }
        counts
    }

    /// Leaves out what is there already.
    pub fn skip_known(&mut self, store: &Store) -> Result<(), StoreError> {
        let saved = store.items(false)?;
        // Compared by name and host first, because an export can hold thousands.
        let hint = |item: &Item| match &item.body {
            Body::Login { username, sites, .. } => {
                format!("{username} {}", sites.first().map(|site| crate::item::host(site)).unwrap_or_default())
            }
            Body::Card { number, .. } if !number.is_empty() => number.clone(),
            _ => item.name.clone(),
        };
        let hints: HashSet<_> = saved.iter().map(|(_, item)| hint(item)).collect();
        let before = self.drafts.len();
        self.drafts.retain(|draft| {
            !hints.contains(&hint(&draft.item)) || !saved.iter().any(|(_, saved)| same(saved, &draft.item))
        });
        let known = before - self.drafts.len();
        if known > 0 {
            self.notes.push(format!("{known} already here, left out."));
        }
        Ok(())
    }

    /// Saves all of it. Phrases need the phrase key.
    pub fn save(self, store: &mut Store, key: Option<&PhraseKey>, now: u64) -> Result<usize, StoreError> {
        if key.is_none() && self.drafts.iter().any(|draft| draft.words.is_some()) {
            return Err(StoreError::Refused("Type your master password to save secret phrases.".into()));
        }
        let count = self.drafts.len();
        for draft in self.drafts {
            store.add(draft.item, draft.words.as_ref().zip(key), now)?;
        }
        Ok(count)
    }
}
