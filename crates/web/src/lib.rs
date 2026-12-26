//! The core of Envi Vault for browsers. It runs in a worker of its own, away from the page.
//!
//! JavaScript around it (`web/src/core.worker.ts`) does what Rust can't do here: it keeps the locked items in the
//! browser's storage and talks to the sync server. Everything goes in and out as JSON.

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::json;
use vault_core::{
    BackupKey, Change, Found, Given, Incoming, Join, Keys, PasswordLock, PhraseKey, Store, VaultKey, check_phrase,
    is_backup, make_backup, now, plain_export, read_file,
};
use wasm_bindgen::prelude::wasm_bindgen;
use zeroize::Zeroizing;

type Told<T> = Result<T, String>;

const WRONG_PASSWORD: &str = "That isn't your master password.";
const LOST_LOCK: &str = "The master password's lock hasn't arrived yet. Check your connection, then try again.";
const SHORTEST_PASSWORD: usize = 12;
/// 3 of 4 means too many guesses for anyone without a lot of time and money.
const WEAKEST_PASSWORD: u8 = 3;

/// An open vault. Dropping it closes the vault.
#[wasm_bindgen]
pub struct Safe {
    store: Store,
    sending: Vec<Change>,
    found: Option<Found>,
    file: Option<BackupKey>,
}

/// Keys on their way in: just made, or just received from another device or the recovery key. The phrase key is in
/// memory until the person has typed a master password for them.
#[wasm_bindgen]
pub struct Arriving {
    keys: Keys,
}

/// A new device's request to join.
#[wasm_bindgen]
pub struct Joining(Join);

#[wasm_bindgen]
impl Arriving {
    /// A new vault.
    #[wasm_bindgen(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Arriving {
        Self { keys: Keys::random() }
    }

    pub fn recover(name: &str, copy: &str, code: String) -> Told<Arriving> {
        let keys = Keys::from_recovery(name, copy, &Zeroizing::new(code));
        Ok(Self { keys: keys.ok_or("That recovery key doesn't open your Vault. It has 24 letters and digits.")? })
    }

    pub fn name(&self) -> String {
        self.keys.vault.name()
    }

    pub fn proof(&self) -> String {
        self.keys.vault.proof()
    }

    /// The recovery key to show once, and the box it opens, for the server.
    pub fn recovery(&self) -> String {
        recovery_json(&self.keys)
    }

    /// An empty vault that isn't finished: it has no master password yet.
    pub fn open(&self) -> Safe {
        Safe::with(Store::new(self.keys.vault.clone()))
    }

    /// Sets the master password, here and on every other device.
    pub fn set_password(&self, safe: &mut Safe, password: String) -> Told<()> {
        let password = good_password(password)?;
        safe.store.set_password_lock(PasswordLock::new(&self.keys, &password), now());
        Ok(())
    }
}

#[wasm_bindgen]
impl Joining {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Joining {
        Self(Join::new())
    }

    pub fn ask(&self) -> String {
        json!({ "code": *self.0.code, "id": self.0.request, "proof": self.0.check }).to_string()
    }

    pub fn answered(&self, answer: &str) -> Told<Arriving> {
        Ok(Arriving { keys: self.0.open(answer).ok_or("The answer couldn't be read. Go back to get a new code.")? })
    }
}

#[wasm_bindgen]
impl Safe {
    fn with(store: Store) -> Self {
        Self { store, sending: vec![], found: None, file: None }
    }

    /// `lock` is what `lock()` returned, `copy` what `copy()` did.
    pub fn unlock(lock: &str, copy: &[u8], password: String) -> Told<Safe> {
        let lock: PasswordLock = serde_json::from_str(lock).map_err(|_| "What this browser kept is damaged.")?;
        let keys = lock.open(&Zeroizing::new(password)).ok_or(WRONG_PASSWORD)?;
        Self::open(keys.vault.clone(), copy)
    }

    /// `keys` is what `keys()` returned.
    pub fn open_with(keys: Vec<u8>, copy: &[u8]) -> Told<Safe> {
        let key = VaultKey::from_bytes(&Zeroizing::new(keys)).ok_or("The saved key is damaged.")?;
        Self::open(key, copy)
    }

    fn open(key: VaultKey, copy: &[u8]) -> Told<Safe> {
        let mut store = Store::open(key, copy).map_err(problem_text)?;
        store.empty_old_trash(now()).map_err(problem_text)?;
        Ok(Self::with(store))
    }

    /// The everyday key, for locking with a passkey. It doesn't open secret phrases.
    pub fn keys(&self) -> Vec<u8> {
        self.store.key().bytes().to_vec()
    }

    pub fn copy(&self) -> Vec<u8> {
        self.store.copy()
    }

    /// What the master password opens. Safe to keep: it takes the password to use it.
    pub fn lock(&self) -> Option<String> {
        self.store.password_lock().map(|lock| to_json(&lock))
    }

    /// Another tab changed something.
    pub fn reload(&mut self, copy: &[u8]) -> Told<()> {
        self.store = Store::open(self.store.key().clone(), copy).map_err(problem_text)?;
        Ok(())
    }

    fn all_keys(&self, password: String) -> Told<Keys> {
        let lock = self.store.password_lock().ok_or(LOST_LOCK)?;
        lock.open(&Zeroizing::new(password)).ok_or_else(|| WRONG_PASSWORD.into())
    }

    /// The phrase key, when a master password was given for it.
    fn phrase_key(&self, password: Option<String>) -> Told<Option<PhraseKey>> {
        Ok(password.map(|password| self.all_keys(password)).transpose()?.map(|keys| keys.phrase.clone()))
    }

    /// Checks the master password without giving anything back.
    pub fn check_password(&self, password: String) -> Told<()> {
        self.all_keys(password).map(drop)
    }

    pub fn change_password(&mut self, password: String, new: String) -> Told<()> {
        let keys = self.all_keys(password)?;
        self.store.set_password_lock(PasswordLock::new(&keys, &good_password(new)?), now());
        Ok(())
    }

    pub fn new_recovery(&self, password: String) -> Told<String> {
        Ok(recovery_json(&self.all_keys(password)?))
    }

    // --- items -------------------------------------------------------------------

    pub fn list(&self) -> Told<String> {
        self.store.list().map(|lines| to_json(&lines)).map_err(problem_text)
    }

    pub fn trash(&self) -> Told<String> {
        self.store.trash().map(|lines| to_json(&lines)).map_err(problem_text)
    }

    /// One item, without its protected values.
    pub fn item(&self, id: &str) -> Told<String> {
        let (created, changed) = self.store.times(id).map_err(problem_text)?;
        let item = self.store.get(id).map_err(problem_text)?;
        let mut view = json!(item.view());
        (view["id"], view["createdAt"], view["changedAt"]) = (id.into(), created.into(), changed.into());
        Ok(view.to_string())
    }

    /// One protected value, because someone asked to see or copy it.
    pub fn field(&self, id: &str, which: &str) -> Told<Option<String>> {
        Ok(self.store.get(id).map_err(problem_text)?.field(which).map(|value| value.to_string()))
    }

    /// The words of a secret phrase. They need the master password every time.
    pub fn words(&self, id: &str, password: String) -> Told<String> {
        let keys = self.all_keys(password)?;
        self.store.words(id, &keys.phrase).map(|words| to_json(&words)).map_err(problem_text)
    }

    pub fn save(&mut self, id: Option<String>, given: String, password: Option<String>) -> Told<String> {
        let given: Zeroizing<Given> = Zeroizing::new(from_json(&Zeroizing::new(given))?);
        let key = self.phrase_key(password)?;
        self.store.save(id.as_deref(), &given, key.as_ref(), now()).map_err(problem_text)
    }

    pub fn remove(&mut self, id: &str) -> Told<()> {
        self.store.remove(id, now()).map_err(problem_text)
    }

    pub fn restore(&mut self, id: &str) -> Told<()> {
        self.store.restore(id, now()).map_err(problem_text)
    }

    pub fn delete(&mut self, id: &str) -> Told<()> {
        self.store.delete(id, now()).map_err(problem_text)
    }

    pub fn health(&self) -> Told<String> {
        let (weak, reused) = self.store.health().map_err(problem_text)?;
        Ok(json!({ "weak": weak, "reused": reused }).to_string())
    }

    // --- files ---------------------------------------------------------------------

    /// Reads an export or a backup, and says what is in it. Nothing is saved yet.
    pub fn read(&mut self, bytes: Vec<u8>) -> Told<String> {
        let bytes = Zeroizing::new(bytes);
        self.forget_file();
        if let Some(file) = is_backup(&bytes) {
            self.file = Some(file);
            return Ok(json!({ "locked": true }).to_string());
        }
        self.show(read_file(&bytes, now())?)
    }

    pub fn open_backup(&mut self, password: String) -> Told<String> {
        let file = self.file.as_ref().ok_or("This took too long. Choose the file again.")?;
        let found = file.open(&Zeroizing::new(password))?;
        self.show(found)
    }

    fn show(&mut self, mut found: Found) -> Told<String> {
        found.skip_known(&self.store).map_err(problem_text)?;
        let shown = json!({ "locked": false, "counts": found.counts(), "notes": found.notes });
        self.found = Some(found);
        Ok(shown.to_string())
    }

    pub fn save_file(&mut self, password: Option<String>) -> Told<usize> {
        let key = self.phrase_key(password)?;
        let found = self.found.take().ok_or("This took too long. Choose the file again.")?;
        self.forget_file();
        found.save(&mut self.store, key.as_ref(), now()).map_err(problem_text)
    }

    pub fn forget_file(&mut self) {
        (self.found, self.file) = (None, None);
    }

    /// Everything in one file with a password of its own.
    pub fn backup(&self, password: String, file_password: String) -> Told<Vec<u8>> {
        let keys = self.all_keys(password)?;
        make_backup(&self.store, &keys.phrase, &good_password(file_password)?).map_err(problem_text)
    }

    /// Everything as plain text, for another app.
    pub fn export(&self, password: String, phrases: bool) -> Told<String> {
        let keys = self.all_keys(password)?;
        let key: Option<&PhraseKey> = phrases.then_some(&keys.phrase);
        plain_export(&self.store, key).map(|text| text.to_string()).map_err(problem_text)
    }

    // --- sync ------------------------------------------------------------------------

    pub fn name(&self) -> String {
        self.store.key().name()
    }

    /// What the server asks for before it changes anything.
    pub fn proof(&self) -> String {
        self.store.key().proof()
    }

    /// The answer for a waiting device, or nothing when the code isn't for that one.
    pub fn answer(&self, password: String, waiting: &str, code: &str) -> Told<Option<String>> {
        #[derive(serde::Deserialize)]
        struct Waiting {
            id: String,
            proof: String,
        }
        let keys = self.all_keys(password)?;
        let waiting: Vec<Waiting> = from_json(waiting)?;
        let found =
            waiting.iter().find_map(|waiting| Some((&waiting.id, keys.answer(&waiting.id, &waiting.proof, code)?)));
        Ok(found.map(|(id, answer)| json!({ "id": id, "answer": answer }).to_string()))
    }

    pub fn place(&self) -> f64 {
        self.store.place() as f64
    }

    pub fn receive(&mut self, items: &str, place: f64) -> Told<String> {
        let items: Vec<Incoming> = from_json(items)?;
        self.store.receive(&items, place as i64, now()).map(|done| to_json(&done)).map_err(problem_text)
    }

    /// Changes the server hasn't got yet, up to `most` of them and about `size` letters.
    pub fn changes(&mut self, most: usize, size: usize) -> String {
        self.sending = self.store.changes(most, size);
        to_json(&self.sending)
    }

    pub fn unsent(&self) -> usize {
        self.store.unsent()
    }

    /// The server took the last changes, except these.
    pub fn sent(&mut self, refused: &str) -> Told<()> {
        let refused: Vec<String> = from_json(refused)?;
        for change in self.sending.drain(..).filter(|change| !refused.contains(&change.id)) {
            self.store.sent(&change).map_err(problem_text)?;
        }
        Ok(())
    }
}

#[wasm_bindgen]
pub fn make_password(length: usize, digits: bool, signs: bool) -> String {
    vault_core::password(length, digits, signs).to_string()
}

#[wasm_bindgen]
pub fn make_passphrase(words: usize) -> String {
    vault_core::passphrase(words).to_string()
}

#[wasm_bindgen]
pub fn strength(password: String, known: Vec<String>) -> u8 {
    let known: Vec<_> = known.iter().map(String::as_str).collect();
    vault_core::strength(&Zeroizing::new(password), &known)
}

#[wasm_bindgen]
pub fn check_words(words: String) -> String {
    to_json(&check_phrase(&Zeroizing::new(words.to_lowercase())))
}

/// The recovery key to show once, and the box it opens, for the server.
fn recovery_json(keys: &Keys) -> String {
    let (code, copy) = keys.recovery();
    json!({ "recoveryKey": *code, "recovery": copy }).to_string()
}

/// The master password guards everything, so a weak one is refused.
fn good_password(password: String) -> Told<Zeroizing<String>> {
    let password = Zeroizing::new(password);
    if password.chars().count() < SHORTEST_PASSWORD {
        return Err(format!("Use at least {SHORTEST_PASSWORD} characters."));
    }
    if vault_core::strength(&password, &["envi", "vault"]) < WEAKEST_PASSWORD {
        return Err("That's too easy to guess. Four or more random words work well.".into());
    }
    Ok(password)
}

fn problem_text(problem: impl std::fmt::Display) -> String {
    problem.to_string()
}

fn to_json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("what we show is always valid JSON")
}

fn from_json<T: DeserializeOwned>(given: &str) -> Told<T> {
    serde_json::from_str(given).map_err(|_| "That couldn't be read.".into())
}
