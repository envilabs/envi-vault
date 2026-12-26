//! Two ways out of Vault: a file locked with a password, and a plain one that other password managers read.

use data_encoding::BASE64;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::import::{Draft, Found};
use crate::item::{Body, Item, Words, site};
use crate::keys::{COST, Cost, PhraseKey, password_lock, random, seal, unseal};
use crate::store::{Store, StoreError};

const KIND: &str = "Envi Vault backup";

#[derive(Serialize, Deserialize)]
struct File {
    kind: String,
    version: u32,
    cost: Cost,
    salt: String,
    sealed: String,
}

impl File {
    fn label(&self) -> Vec<u8> {
        format!("envi-vault backup v{} {} {}", self.version, json!(self.cost), self.salt).into_bytes()
    }
}

#[derive(Serialize, Deserialize)]
struct Written {
    item: Item,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    words: Option<Words>,
}

/// A backup file that waits for its password.
pub struct BackupKey(File);

pub fn is_backup(bytes: &[u8]) -> Option<BackupKey> {
    serde_json::from_slice::<File>(bytes).ok().filter(|file| file.kind == KIND).map(BackupKey)
}

impl BackupKey {
    pub fn open(&self, password: &str) -> Result<Found, String> {
        let file = &self.0;
        if file.version != 1 {
            return Err("This backup needs a newer version of Envi Vault.".into());
        }
        let decode = |text: &str| BASE64.decode(text.as_bytes()).ok();
        let lock = decode(&file.salt)
            .and_then(|salt| salt.try_into().ok())
            .and_then(|salt| password_lock(password, &salt, file.cost))
            .ok_or("This backup file is damaged.")?;
        let plain = decode(&file.sealed).and_then(|sealed| unseal(&lock, &file.label(), &sealed));
        let items: Vec<Written> = serde_json::from_slice(&plain.ok_or("That password doesn't open this backup.")?)
            .map_err(|_| "This backup needs a newer version of Envi Vault.")?;
        let checked = |mut written: Written| {
            // Anyone can make a backup file, so its addresses are checked like those of any other file.
            if let Body::Login { sites, .. } = &mut written.item.body {
                *sites = sites.iter().filter_map(|text| site(text)).collect();
            }
            Draft { item: written.item, words: written.words }
        };
        let drafts = items.into_iter().map(checked).collect();
        Ok(Found { drafts, notes: vec![] })
    }
}

fn everything(store: &Store, key: &PhraseKey) -> Result<Vec<Written>, StoreError> {
    let with_words = |(id, item): (String, Item)| {
        let words = matches!(item.body, Body::Phrase { .. }).then(|| store.words(&id, key)).transpose()?;
        Ok(Written { item, words })
    };
    store.items(false)?.into_iter().map(with_words).collect()
}

/// Every item in one file, locked with `password`. Slow on purpose.
pub fn make_backup(store: &Store, key: &PhraseKey, password: &str) -> Result<Vec<u8>, StoreError> {
    let salt = random::<16>();
    let mut file =
        File { kind: KIND.into(), version: 1, cost: COST, salt: BASE64.encode(&salt), sealed: String::new() };
    let plain = Zeroizing::new(serde_json::to_vec(&everything(store, key)?).expect("items are always valid JSON"));
    let lock = password_lock(password, &salt, COST).expect("our own cost is valid");
    file.sealed = BASE64.encode(&seal(&lock, &file.label(), &plain));
    Ok(serde_json::to_vec(&file).expect("a file is always valid JSON"))
}

/// Every item as plain text, in the format of Bitwarden, which most password managers read. Phrases only when asked for.
pub fn plain_export(store: &Store, phrases: Option<&PhraseKey>) -> Result<Zeroizing<String>, StoreError> {
    let mut items = vec![];
    for (id, item) in store.items(false)? {
        let mut written = json!({ "type": 2, "name": item.name, "notes": item.notes, "favorite": false, "secureNote": { "type": 0 } });
        let or_null = |text: &str| if text.is_empty() { Value::Null } else { text.into() };
        match &item.body {
            Body::Note => {}
            Body::Login { username, password, sites, .. } => {
                let uris: Vec<_> = sites.iter().map(|site| json!({ "match": null, "uri": site })).collect();
                written["type"] = 1.into();
                written["login"] =
                    json!({ "username": or_null(username), "password": or_null(password), "uris": uris, "totp": null });
            }
            Body::Card { holder, number, expiry, code, pin } => {
                let (month, year) = expiry.split_once('/').unwrap_or((expiry, ""));
                written["type"] = 3.into();
                written["card"] = json!({ "cardholderName": or_null(holder), "number": or_null(number), "code": or_null(code),
                    "expMonth": or_null(month.trim()), "expYear": or_null(year.trim()), "brand": null });
                if !pin.is_empty() {
                    written["fields"] = json!([{ "name": "PIN", "value": pin, "type": 1 }]);
                }
            }
            Body::Phrase { addresses, .. } => {
                let Some(key) = phrases else { continue };
                let words = store.words(&id, key)?;
                let extra = if words.passphrase.is_empty() {
                    String::new()
                } else {
                    format!("\nPassphrase: {}", words.passphrase)
                };
                written["notes"] =
                    format!("{}{extra}\n{}\n{}", words.words, addresses.join("\n"), item.notes).trim().into();
            }
            Body::Contact { phones, emails, address, birthday } => {
                let (first, last) = item.name.rsplit_once(' ').unwrap_or((&item.name, ""));
                let more = phones
                    .iter()
                    .skip(1)
                    .map(|phone| format!("Phone: {phone}"))
                    .chain(emails.iter().skip(1).map(|email| format!("Email: {email}")));
                let more = more.chain((!birthday.is_empty()).then(|| format!("Birthday: {birthday}")));
                let notes: Vec<_> =
                    [item.notes.clone()].into_iter().chain(more).filter(|line| !line.is_empty()).collect();
                written["type"] = 4.into();
                written["notes"] = notes.join("\n").into();
                written["identity"] = json!({ "firstName": or_null(first), "lastName": or_null(last), "phone": phones.first(),
                    "email": emails.first(), "address1": or_null(address) });
            }
        }
        if written["type"] != 2 {
            written.as_object_mut().expect("it was made above").remove("secureNote");
        }
        items.push(written);
    }
    let file = json!({ "encrypted": false, "folders": [], "items": items });
    Ok(Zeroizing::new(serde_json::to_string_pretty(&file).expect("this is always valid JSON")))
}
