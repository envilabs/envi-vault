//! Every item, locked one by one, and how the devices of one person agree on them.
//!
//! An item is locked together with its id and version. So a server can hold it back or lose it, but not read it, change
//! it, swap it with another, or pass off an old one as new. The same locked box is kept on the device and sent.

use std::collections::BTreeMap;
use std::fmt;

use data_encoding::{BASE64, HEXLOWER};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::generate::strength;
use crate::item::{Body, Given, Item, Line, Words};
use crate::keys::{Lock, PasswordLock, PhraseKey, VaultKey, random, seal, unseal};

/// Boxes are padded to a multiple of this, so their size doesn't hint at what is inside.
const PAD: usize = 512;
/// Removed items can be brought back for this long.
const TRASH_SECONDS: u64 = 30 * 24 * 60 * 60;
/// The master password's lock syncs as an item too, always under this name.
const LOCK_ID: &str = "00000000000000000000000000000000";

/// What is inside a box. Without an item or a lock, something was deleted for good.
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    item: Option<Item>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lock: Option<PasswordLock>,
    removed_at: Option<u64>,
    created_at: u64,
    changed_at: u64,
}

#[derive(Clone, Serialize, Deserialize)]
struct Row {
    /// The version its box is tied to.
    version: i64,
    sealed: String,
    /// The version the server has. 0 means it isn't there.
    base: i64,
    /// The highest version this device ever saw.
    seen: i64,
    /// The number of the newest change here, and of the last one the server got.
    edit: i64,
    sent: i64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Rows {
    format: u32,
    /// How far this device has read the server's changes.
    place: i64,
    /// Something couldn't be read, perhaps because it was made by a newer version of the app.
    #[serde(default)]
    unread: bool,
    rows: BTreeMap<String, Row>,
}
const FORMAT: u32 = 1;

pub struct Store {
    key: VaultKey,
    kept: Rows,
}

/// Something to send to the person's other devices.
#[derive(Debug, Serialize)]
pub struct Change {
    pub id: String,
    /// The version this one replaces on the server. 0 means it isn't there yet.
    pub base: i64,
    pub version: i64,
    pub sealed: String,
    #[serde(skip)]
    edit: i64,
}

/// Something another device sent.
#[derive(Clone, Debug, Deserialize)]
pub struct Incoming {
    pub id: String,
    pub version: i64,
    pub sealed: String,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Received {
    /// The list looks different now.
    pub changed: bool,
    /// Items that didn't open. They are left out.
    pub unreadable: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum StoreError {
    /// What this device kept was changed outside the app, or isn't ours.
    Damaged,
    TooNew,
    NotFound,
    Refused(String),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Damaged => {
                "What this device kept is damaged. Sign out here, then sign in again to get your items back."
            }
            Self::TooNew => "This vault needs a newer version of Envi Vault. Reload the page.",
            Self::NotFound => "That item isn't here any more.",
            Self::Refused(why) => why,
        })
    }
}

impl std::error::Error for StoreError {}

type Done<T> = Result<T, StoreError>;

impl Store {
    pub fn new(key: VaultKey) -> Self {
        Self { key, kept: Rows { format: FORMAT, ..Rows::default() } }
    }

    /// `copy` is what `copy()` returned before.
    pub fn open(key: VaultKey, copy: &[u8]) -> Done<Self> {
        let mut kept: Rows = serde_json::from_slice(copy).map_err(|_| StoreError::Damaged)?;
        if kept.format > FORMAT {
            return Err(StoreError::TooNew);
        }
        if kept.unread {
            // This version may understand it, so read everything again.
            (kept.unread, kept.place) = (false, 0);
        }
        Ok(Self { key, kept })
    }

    /// Everything, ready to be kept on this device. Every item in it is locked.
    pub fn copy(&self) -> Vec<u8> {
        serde_json::to_vec(&self.kept).expect("rows are always valid JSON")
    }

    pub fn key(&self) -> &VaultKey {
        &self.key
    }

    // --- items -------------------------------------------------------------------

    pub fn list(&self) -> Done<Vec<Line>> {
        self.lines(false)
    }

    /// Items removed in the last 30 days.
    pub fn trash(&self) -> Done<Vec<Line>> {
        self.lines(true)
    }

    fn lines(&self, removed: bool) -> Done<Vec<Line>> {
        let mut lines: Vec<_> = self
            .items(removed)?
            .into_iter()
            .map(|(id, item)| {
                let line = item.line(id);
                (line.name.to_lowercase(), line)
            })
            .collect();
        lines.sort_by(|(name, line), (other_name, other)| {
            (name, &line.about, &line.id).cmp(&(other_name, &other.about, &other.id))
        });
        Ok(lines.into_iter().map(|(_, line)| line).collect())
    }

    /// One damaged item stops everything, so nobody relies on a vault that was tampered with without knowing.
    pub(crate) fn items(&self, removed: bool) -> Done<Vec<(String, Item)>> {
        let mut items = vec![];
        for id in self.kept.rows.keys().filter(|id| *id != LOCK_ID) {
            let kept = self.kept(id)?;
            if kept.removed_at.is_some() == removed
                && let Some(item) = kept.item
            {
                items.push((id.clone(), item));
            }
        }
        Ok(items)
    }

    pub fn get(&self, id: &str) -> Done<Item> {
        let kept = self.kept(id)?;
        kept.item.filter(|_| kept.removed_at.is_none()).ok_or(StoreError::NotFound)
    }

    /// When an item was made and last changed.
    pub fn times(&self, id: &str) -> Done<(u64, u64)> {
        let kept = self.kept(id)?;
        Ok((kept.created_at, kept.changed_at))
    }

    /// Saves what someone typed: a new item, or a change to the one called `id`. New words need the phrase key.
    pub fn save(&mut self, id: Option<&str>, given: &Given, phrase: Option<&PhraseKey>, now: u64) -> Done<String> {
        let before = id.map(|id| self.get(id)).transpose()?;
        let id = id.map_or_else(new_id, str::to_owned);
        let sealed = given.new_words().map(|words| {
            let key =
                phrase.ok_or_else(|| StoreError::Refused("Type your master password to change the words.".into()))?;
            let count = words.words.split_whitespace().count();
            if count == 0 {
                return Err(StoreError::Refused("Type the words first.".into()));
            }
            Ok((self.seal_words(&id, &words, key), count))
        });
        let item = Item::from_given(given, before.as_ref(), sealed.transpose()?, now).map_err(StoreError::Refused)?;
        self.put(&id, item, now);
        Ok(id)
    }

    /// Adds one that is ready, such as from an import.
    pub(crate) fn add(&mut self, mut item: Item, words: Option<(&Words, &PhraseKey)>, now: u64) -> Done<()> {
        let id = new_id();
        if let (Body::Phrase { sealed, count, .. }, Some((words, key))) = (&mut item.body, words) {
            (*sealed, *count) = (self.seal_words(&id, words, key), words.words.split_whitespace().count());
        }
        item.check().map_err(StoreError::Refused)?;
        self.put(&id, item, now);
        Ok(())
    }

    fn put(&mut self, id: &str, item: Item, now: u64) {
        let created_at = self.kept(id).map_or(now, |kept| kept.created_at);
        self.write(id, Kept { item: Some(item), created_at, ..Kept::default() }, now);
    }

    pub fn remove(&mut self, id: &str, now: u64) -> Done<()> {
        let kept = self.kept(id)?;
        if kept.item.is_none() || kept.removed_at.is_some() {
            return Err(StoreError::NotFound);
        }
        self.write(id, Kept { removed_at: Some(now), ..kept }, now);
        Ok(())
    }

    pub fn restore(&mut self, id: &str, now: u64) -> Done<()> {
        let kept = self.kept(id)?;
        if kept.item.is_none() || kept.removed_at.is_none() {
            return Err(StoreError::NotFound);
        }
        self.write(id, Kept { removed_at: None, ..kept }, now);
        Ok(())
    }

    /// Deletes a removed item for good.
    pub fn delete(&mut self, id: &str, now: u64) -> Done<()> {
        if self.kept(id)?.removed_at.is_none() {
            return Err(StoreError::NotFound);
        }
        if self.kept.rows[id].base == 0 && self.kept.rows[id].seen == 0 {
            self.kept.rows.remove(id);
        } else {
            // Other devices have to hear about it, so an empty box stays.
            self.write(id, Kept { removed_at: Some(now), ..Kept::default() }, now);
        }
        Ok(())
    }

    /// Deletes what has been in the trash for more than 30 days.
    pub fn empty_old_trash(&mut self, now: u64) -> Done<()> {
        let ids: Vec<_> = self.kept.rows.keys().cloned().collect();
        for id in ids {
            let kept = self.kept(&id)?;
            if kept.item.is_some() && kept.removed_at.is_some_and(|at| at + TRASH_SECONDS < now) {
                self.delete(&id, now)?;
            }
        }
        Ok(())
    }

    // --- secret phrases ------------------------------------------------------------

    pub fn words(&self, id: &str, key: &PhraseKey) -> Done<Words> {
        let item = self.get(id)?;
        let Body::Phrase { sealed, .. } = &item.body else { return Err(StoreError::NotFound) };
        let plain = BASE64.decode(sealed.as_bytes()).ok().and_then(|s| unseal(&key.lock(), &self.words_label(id), &s));
        plain.and_then(|plain| serde_json::from_slice(&plain).ok()).ok_or(StoreError::Damaged)
    }

    fn seal_words(&self, id: &str, words: &Words, key: &PhraseKey) -> String {
        seal_padded(&key.lock(), &self.words_label(id), words)
    }

    fn words_label(&self, id: &str) -> Vec<u8> {
        format!("envi-vault phrase v1 {} {id}", self.key.name()).into_bytes()
    }

    // --- the master password -------------------------------------------------------

    /// What opens this vault on every device. Changing it here changes it everywhere.
    pub fn password_lock(&self) -> Option<PasswordLock> {
        self.kept(LOCK_ID).ok()?.lock
    }

    pub fn set_password_lock(&mut self, lock: PasswordLock, now: u64) {
        self.write(LOCK_ID, Kept { lock: Some(lock), created_at: now, ..Kept::default() }, now);
    }

    // --- health ----------------------------------------------------------------------

    /// Items with a password that is easy to guess, and groups that share one.
    pub fn health(&self) -> Done<(Vec<String>, Vec<Vec<String>>)> {
        let (mut weak, mut passwords) = (vec![], vec![]);
        for (id, item) in self.items(false)? {
            let Body::Login { username, sites, .. } = &item.body else { continue };
            let Some(password) = item.field("password") else { continue };
            let known = [username.as_str(), &item.name].into_iter().chain(sites.iter().map(String::as_str));
            if strength(&password, &known.collect::<Vec<_>>()) < 3 {
                weak.push(id.clone());
            }
            passwords.push((password, id));
        }
        passwords.sort_by(|(password, _), (other, _)| password.as_str().cmp(other.as_str()));
        let groups = passwords.chunk_by(|(password, _), (other, _)| password == other).filter(|group| group.len() > 1);
        Ok((weak, groups.map(|group| group.iter().map(|(_, id)| id.clone()).collect()).collect()))
    }

    // --- sync ------------------------------------------------------------------------

    pub fn place(&self) -> i64 {
        self.kept.place
    }

    /// Everything the server hasn't got yet, up to `most` items and about `size` letters.
    pub fn changes(&self, most: usize, size: usize) -> Vec<Change> {
        let mut total = 0;
        self.kept
            .rows
            .iter()
            .filter(|(_, row)| row.edit != row.sent)
            .take(most)
            .take_while(|(_, row)| {
                let first = total == 0;
                total += row.sealed.len() + 200;
                first || total < size
            })
            .map(|(id, row)| Change {
                id: id.clone(),
                base: row.base,
                version: row.version,
                sealed: row.sealed.clone(),
                edit: row.edit,
            })
            .collect()
    }

    pub fn unsent(&self) -> usize {
        self.kept.rows.values().filter(|row| row.edit != row.sent).count()
    }

    /// The server took this change. If the item was changed again meanwhile, that is still to be sent.
    pub fn sent(&mut self, change: &Change) -> Done<()> {
        let Some(row) = self.kept.rows.get_mut(&change.id) else { return Ok(()) };
        (row.base, row.seen, row.sent) = (change.version, row.seen.max(change.version), change.edit);
        if row.edit != row.sent { self.renew(&change.id) } else { Ok(()) }
    }

    /// Takes in what other devices changed. When both sides changed an item, the later change wins.
    pub fn receive(&mut self, items: &[Incoming], place: i64, now: u64) -> Done<Received> {
        let mut done = Received::default();
        for new in items {
            let here = self.kept.rows.get(&new.id).cloned();
            let (seen, unsent) = here.as_ref().map_or((0, false), |row| (row.seen, row.edit != row.sent));
            if new.version == seen {
                continue;
            }
            if new.version < seen {
                // The server went back in time. What is here is newer, so send it again.
                let row = self.kept.rows.get_mut(&new.id).expect("something was seen here");
                (row.base, row.sent) = (new.version, row.edit - 1);
                self.renew(&new.id)?;
                continue;
            }
            let valid = new.id.len() == 32 && new.id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
            let theirs = valid.then(|| self.open_box(&new.id, new.version, &new.sealed)).flatten();
            let Some(theirs) = theirs.filter(|kept| (new.id == LOCK_ID) == kept.lock.is_some()) else {
                done.unreadable += 1;
                self.kept.unread = true;
                continue;
            };
            let ours = here.is_some().then(|| self.kept(&new.id)).transpose()?;
            if let (true, Some(mut ours)) = (unsent, ours) {
                let (we_win, at) =
                    (ours.changed_at > theirs.changed_at, now.max(ours.changed_at).max(theirs.changed_at));
                if we_win {
                    let row = self.kept.rows.get_mut(&new.id).expect("it was read above");
                    (row.base, row.seen) = (new.version, new.version);
                    if let (Some(item), Some(lost)) = (&mut ours.item, &theirs.item) {
                        item.keep_password_of(lost, at);
                    }
                    self.write(&new.id, ours, now);
                    done.changed = true;
                    continue;
                }
                let mut theirs = theirs;
                self.take(new);
                if let (Some(item), Some(lost)) = (&mut theirs.item, &ours.item)
                    && item.keep_password_of(lost, at)
                {
                    self.write(&new.id, theirs, now);
                }
            } else {
                self.take(new);
            }
            done.changed = true;
        }
        self.kept.place = place;
        Ok(done)
    }

    fn take(&mut self, new: &Incoming) {
        let edit = self.kept.rows.get(&new.id).map_or(0, |row| row.edit) + 1;
        let row = Row {
            version: new.version,
            sealed: new.sealed.clone(),
            base: new.version,
            seen: new.version,
            edit,
            sent: edit,
        };
        self.kept.rows.insert(new.id.clone(), row);
    }

    // --- boxes -------------------------------------------------------------------------

    fn kept(&self, id: &str) -> Done<Kept> {
        let row = self.kept.rows.get(id).ok_or(StoreError::NotFound)?;
        self.open_box(id, row.version, &row.sealed).ok_or(StoreError::Damaged)
    }

    /// Locks a change under the next version. A change made after seeing another always counts as later, even when this
    /// device's clock is behind.
    fn write(&mut self, id: &str, kept: Kept, now: u64) {
        let before = self.kept(id).map_or(0, |kept| kept.changed_at + 1);
        let changed_at = now.max(before).max(kept.changed_at + 1);
        let (base, seen, edit, sent) =
            self.kept.rows.get(id).map_or((0, 0, 0, 0), |row| (row.base, row.seen, row.edit, row.sent));
        let version = base.max(seen) + 1;
        let sealed = self.seal_box(id, version, &Kept { changed_at, ..kept });
        self.kept.rows.insert(id.into(), Row { version, sealed, base, seen, edit: edit + 1, sent });
    }

    /// Ties a box to a new version without calling it a new change.
    fn renew(&mut self, id: &str) -> Done<()> {
        let kept = self.kept(id)?;
        let row = &self.kept.rows[id];
        let version = row.base.max(row.seen) + 1;
        let sealed = self.seal_box(id, version, &kept);
        let row = self.kept.rows.get_mut(id).expect("it was read above");
        (row.version, row.sealed) = (version, sealed);
        Ok(())
    }

    fn seal_box(&self, id: &str, version: i64, kept: &Kept) -> String {
        seal_padded(&self.key.lock(), &self.label(id, version), kept)
    }

    fn open_box(&self, id: &str, version: i64, sealed: &str) -> Option<Kept> {
        let sealed = BASE64.decode(sealed.as_bytes()).ok()?;
        serde_json::from_slice(&unseal(&self.key.lock(), &self.label(id, version), &sealed)?).ok()
    }

    fn label(&self, id: &str, version: i64) -> Vec<u8> {
        format!("envi-vault item v1 {} {id} {version}", self.key.name()).into_bytes()
    }
}

/// Locks a value as JSON, padded so its size doesn't hint at what is inside. Spaces after JSON change nothing when
/// it is read.
fn seal_padded(lock: &Lock, label: &[u8], value: &impl Serialize) -> String {
    let mut plain = Zeroizing::new(serde_json::to_vec(value).expect("what we lock is always valid JSON"));
    let padded = plain.len().next_multiple_of(PAD);
    plain.resize(padded, b' ');
    BASE64.encode(&seal(lock, label, &plain))
}

fn new_id() -> String {
    HEXLOWER.encode(&random::<16>())
}

/// Seconds since 1970. The standard clock doesn't exist in browsers, and `web_time` is the same one elsewhere.
pub fn now() -> u64 {
    web_time::SystemTime::now().duration_since(web_time::UNIX_EPOCH).map_or(0, |since| since.as_secs())
}
