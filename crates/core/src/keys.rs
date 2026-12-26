//! The two keys of a vault, and the four things that can open them: the master password, a recovery key, an answer from
//! a device that has them already, and a passkey (which only gets the first key, see `Keys::everyday`).

use std::fmt;

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use data_encoding::{BASE64, HEXLOWER};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

/// What locks and opens a box. The label it is given is tied to what is inside.
pub(crate) type Lock = XChaCha20Poly1305;
const NONCE: usize = 24;
/// Letters and digits that can't be mistaken for each other. 32 of them, so each carries five bits.
const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// 60 random bits for ten minutes. Each guess also costs a round of `stretch`.
const JOIN_CODE: usize = 12;
/// 120 random bits, because this one stays on the server for years.
const RECOVERY_KEY: usize = 24;

/// 64 MB of memory, three rounds.
pub(crate) const COST: Cost = Cost { memory: 64 * 1024, rounds: 3 };
/// A file that asks for more than this isn't one of ours.
const HIGHEST: Cost = Cost { memory: 256 * 1024, rounds: 10 };

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Cost {
    memory: u32,
    rounds: u32,
}

impl Cost {
    /// Never less than we ask for ourselves, so nobody can hand us a lock that is easy to guess.
    fn fair(self) -> bool {
        (COST.memory..=HIGHEST.memory).contains(&self.memory) && (COST.rounds..=HIGHEST.rounds).contains(&self.rounds)
    }
}

/// Opens every item. `name` says which vault this is and isn't secret.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct VaultKey {
    name: [u8; 16],
    key: [u8; 32],
}

/// Opens secret phrases, on top of the vault key. It is only in memory while a phrase is read or written.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct PhraseKey([u8; 32]);

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct Keys {
    pub vault: VaultKey,
    pub phrase: PhraseKey,
}

impl fmt::Debug for Keys {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Keys(hidden)")
    }
}

impl VaultKey {
    pub fn name(&self) -> String {
        HEXLOWER.encode(&self.name)
    }

    /// For locking with a passkey. A phrase stays closed to whoever has only this.
    pub fn bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new([self.name.as_slice(), &self.key].concat())
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let (name, key) = bytes.split_first_chunk()?;
        Some(Self { name: *name, key: key.try_into().ok()? })
    }

    /// Shows the server that this device has the key, without giving it away. So someone who only got into the Envi
    /// account can't replace or delete anything.
    pub fn proof(&self) -> String {
        let mut mac = <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(&self.key).expect("any length of key works");
        mac.update(format!("envi-vault proof v1 {}", self.name()).as_bytes());
        HEXLOWER.encode(&mac.finalize().into_bytes())
    }

    pub(crate) fn lock(&self) -> Lock {
        XChaCha20Poly1305::new((&self.key).into())
    }
}

impl PhraseKey {
    pub(crate) fn lock(&self) -> Lock {
        XChaCha20Poly1305::new((&self.0).into())
    }
}

impl Keys {
    pub fn random() -> Self {
        Self { vault: VaultKey { name: random(), key: random() }, phrase: PhraseKey(random()) }
    }

    fn bytes(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new([self.vault.bytes().as_slice(), &self.phrase.0].concat())
    }

    fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let (vault, phrase) = bytes.split_last_chunk()?;
        Some(Self { vault: VaultKey::from_bytes(vault)?, phrase: PhraseKey(*phrase) })
    }

    /// Makes a recovery key, and the locked copy of these keys that it opens. The server keeps the copy.
    pub fn recovery(&self) -> (Zeroizing<String>, String) {
        let (code, salt) = (new_code(RECOVERY_KEY), random::<16>());
        let lock = code_lock(&code, &salt).expect("our own cost is valid");
        let sealed = seal(&lock, &recovery_label(&self.vault.name()), &self.bytes());
        (code, BASE64.encode(&[salt.as_slice(), &sealed].concat()))
    }

    /// `None` when the recovery key is wrong.
    pub fn from_recovery(name: &str, copy: &str, code: &str) -> Option<Self> {
        let copy = BASE64.decode(copy.as_bytes()).ok()?;
        let (salt, sealed) = copy.split_first_chunk()?;
        let lock = code_lock(&clean(code, RECOVERY_KEY)?, salt)?;
        let keys = Self::from_bytes(&unseal(&lock, &recovery_label(name), sealed)?)?;
        (keys.vault.name() == name).then_some(keys)
    }

    /// Answers a new device. `None` when the code doesn't belong to this request.
    pub fn answer(&self, request: &str, check: &str, code: &str) -> Option<String> {
        let lock = join_lock(request, &clean(code, JOIN_CODE)?)?;
        unseal(&lock, &join_label(request, "check"), &BASE64.decode(check.as_bytes()).ok()?)?;
        Some(BASE64.encode(&seal(&lock, &join_label(request, "answer"), &self.bytes())))
    }
}

/// Both keys, locked with the master password. Each device keeps one, and it travels between devices only inside a
/// sealed item, so the server never gets anything to guess the password with.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PasswordLock {
    name: String,
    cost: Cost,
    salt: String,
    vault: String,
    phrase: String,
}

impl PasswordLock {
    /// Slow on purpose.
    pub fn new(keys: &Keys, password: &str) -> Self {
        let mut made = Self {
            name: keys.vault.name(),
            cost: COST,
            salt: BASE64.encode(&random::<16>()),
            vault: String::new(),
            phrase: String::new(),
        };
        let lock = made.lock(password).expect("our own cost is valid");
        made.vault = BASE64.encode(&seal(&lock, &made.label("vault"), &keys.vault.bytes()));
        made.phrase = BASE64.encode(&seal(&lock, &made.label("phrase"), &keys.phrase.0));
        made
    }

    /// `None` when the password is wrong.
    pub fn open(&self, password: &str) -> Option<Keys> {
        let lock = self.lock(password)?;
        let open_part = |name, sealed: &str| unseal(&lock, &self.label(name), &BASE64.decode(sealed.as_bytes()).ok()?);
        let vault = VaultKey::from_bytes(&open_part("vault", &self.vault)?)?;
        let phrase = PhraseKey(open_part("phrase", &self.phrase)?.as_slice().try_into().ok()?);
        (vault.name() == self.name).then_some(Keys { vault, phrase })
    }

    fn lock(&self, password: &str) -> Option<Lock> {
        let salt = BASE64.decode(self.salt.as_bytes()).ok()?.try_into().ok()?;
        password_lock(password, &salt, self.cost)
    }

    fn label(&self, part: &str) -> Vec<u8> {
        let Cost { memory, rounds } = self.cost;
        format!("envi-vault password v1 {part} {} {memory} {rounds} {}", self.name, self.salt).into_bytes()
    }
}

/// A new device asking to join. The code never goes to the server, so the server can neither open the answer nor make
/// one up.
pub struct Join {
    pub request: String,
    pub code: Zeroizing<String>,
    /// Lets the other device notice a typing mistake.
    pub check: String,
    lock: Lock,
}

impl Join {
    pub fn new() -> Self {
        let (request, code) = (HEXLOWER.encode(&random::<16>()), new_code(JOIN_CODE));
        let lock = join_lock(&request, &code).expect("our own cost is valid");
        let check = BASE64.encode(&seal(&lock, &join_label(&request, "check"), b"ok"));
        Self { request, code, check, lock }
    }

    pub fn open(&self, answer: &str) -> Option<Keys> {
        let answer = BASE64.decode(answer.as_bytes()).ok()?;
        Keys::from_bytes(&unseal(&self.lock, &join_label(&self.request, "answer"), &answer)?)
    }
}

impl Default for Join {
    fn default() -> Self {
        Self::new()
    }
}

fn recovery_label(name: &str) -> Vec<u8> {
    format!("envi-vault recovery v1 {name}").into_bytes()
}

fn join_label(request: &str, part: &str) -> Vec<u8> {
    format!("envi-vault join v1 {request} {part}").into_bytes()
}

fn join_lock(request: &str, code: &str) -> Option<Lock> {
    code_lock(code, &HEXLOWER.decode(request.as_bytes()).ok()?.try_into().ok()?)
}

fn code_lock(code: &str, salt: &[u8; 16]) -> Option<Lock> {
    password_lock(&code.replace('-', ""), salt, COST)
}

/// The slow step that turns something a person types into a key.
pub(crate) fn password_lock(password: &str, salt: &[u8; 16], cost: Cost) -> Option<Lock> {
    if !cost.fair() {
        return None;
    }
    let cost = Params::new(cost.memory, cost.rounds, 1, Some(32)).ok()?;
    let mut key = Zeroizing::new([0; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, cost)
        .hash_password_into(password.as_bytes(), salt, &mut *key)
        .ok()?;
    Some(XChaCha20Poly1305::new((&*key).into()))
}

/// Random letters in groups of four.
fn new_code(length: usize) -> Zeroizing<String> {
    let bytes = Zeroizing::new(random::<RECOVERY_KEY>());
    let mut code = Zeroizing::new(String::new());
    for (at, byte) in bytes[..length].iter().enumerate() {
        if at > 0 && at % 4 == 0 {
            code.push('-');
        }
        // 256 is a multiple of 32, so every letter is equally likely.
        code.push(LETTERS[usize::from(byte % 32)].into());
    }
    code
}

/// Reads a code the way people type it: any case, any spacing, and the letters we never use taken for the digits they
/// look like.
fn clean(code: &str, length: usize) -> Option<Zeroizing<String>> {
    let mut clean = Zeroizing::new(String::new());
    for letter in code.chars().filter(|letter| !letter.is_whitespace() && *letter != '-') {
        clean.push(match letter.to_ascii_uppercase() {
            'I' | 'L' => '1',
            'O' => '0',
            other if other.is_ascii() && LETTERS.contains(&(other as u8)) => other,
            _ => return None,
        });
    }
    (clean.len() == length).then_some(clean)
}

/// Hides `plain` and ties it to `label`, so it can't be passed off as something else.
pub(crate) fn seal(lock: &Lock, label: &[u8], plain: &[u8]) -> Vec<u8> {
    let nonce: [u8; NONCE] = random();
    let locked = lock
        .encrypt(&XNonce::from(nonce), Payload { msg: plain, aad: label })
        .expect("an item is far below the size limit");
    [nonce.as_slice(), &locked].concat()
}

pub(crate) fn unseal(lock: &Lock, label: &[u8], sealed: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let (nonce, locked) = sealed.split_first_chunk::<NONCE>()?;
    lock.decrypt(&XNonce::from(*nonce), Payload { msg: locked, aad: label }).ok().map(Zeroizing::new)
}

pub(crate) fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system can always give random bytes");
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_master_password_opens_both_keys() {
        let keys = Keys::random();
        let lock = PasswordLock::new(&keys, "a long master password");
        assert_eq!(lock.open("a long master password").unwrap().bytes(), keys.bytes());
        assert!(lock.open("another password").is_none());
        // Every part is tied to the rest.
        let changed = |change: fn(&mut PasswordLock)| {
            let mut other = lock.clone();
            change(&mut other);
            other.open("a long master password")
        };
        assert!(changed(|lock| std::mem::swap(&mut lock.vault, &mut lock.phrase)).is_none());
        assert!(changed(|lock| lock.name = "00".repeat(16)).is_none());
        assert!(changed(|lock| lock.cost.memory = 8).is_none(), "a weaker lock is refused");
        assert!(changed(|lock| lock.cost.memory = u32::MAX).is_none());
        assert_ne!(PasswordLock::new(&keys, "a long master password"), lock);
    }

    #[test]
    fn the_recovery_key_brings_the_keys_back() {
        let keys = Keys::random();
        let (name, (code, copy)) = (keys.vault.name(), keys.recovery());
        assert_eq!(code.len(), 29);
        let sloppy = code.to_lowercase().replace('-', "  ").replace('1', "l").replace('0', "o");
        assert_eq!(Keys::from_recovery(&name, &copy, &sloppy).unwrap().bytes(), keys.bytes());

        assert!(Keys::from_recovery(&Keys::random().vault.name(), &copy, &code).is_none(), "another vault");
        assert!(Keys::from_recovery(&name, &copy, &keys.recovery().0).is_none());
        assert!(Keys::from_recovery(&name, &copy, "").is_none());
        assert!(Keys::from_recovery(&name, "AAAA", &code).is_none());
    }

    #[test]
    fn a_new_device_joins_with_the_code_on_its_screen() {
        let (keys, join) = (Keys::random(), Join::new());
        assert_eq!(join.code.len(), 14);
        let answer = keys.answer(&join.request, &join.check, &join.code).unwrap();
        assert_eq!(join.open(&answer).unwrap().bytes(), keys.bytes());

        // Without the code nobody can make an answer, not even by handing back what was sent.
        assert!(join.open(&join.check).is_none());
        let other = Join::new();
        assert!(keys.answer(&join.request, &join.check, &other.code).is_none());
        assert!(join.open(&keys.answer(&other.request, &other.check, &other.code).unwrap()).is_none());
        assert!(keys.answer("nonsense", &join.check, &join.code).is_none());
        assert!(keys.answer(&join.request, &join.check, "ABCD-EFGH").is_none());
    }

    #[test]
    fn the_proof_belongs_to_one_vault_and_gives_nothing_away() {
        let keys = Keys::random();
        assert_eq!(keys.vault.proof(), keys.vault.clone().proof());
        assert_ne!(keys.vault.proof(), Keys::random().vault.proof());
        assert!(!keys.vault.proof().contains(&HEXLOWER.encode(&keys.vault.key)));
    }

    #[test]
    fn keys_never_show_themselves() {
        assert_eq!(format!("{:?}", Keys::random()), "Keys(hidden)");
    }
}
