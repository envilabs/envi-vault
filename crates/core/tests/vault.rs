//! Several devices with one vault, and a server that may be honest or not.

#![allow(clippy::unwrap_used)]

use std::collections::BTreeMap;

use vault_core::*;

const PASSWORD: &str = "a long master password";
const PHRASE: &str = "legal winner thank year wave sausage worth useful legal winner thank yellow";

fn login(name: &str, password: &str) -> Given {
    Given {
        kind: "login".into(),
        name: name.into(),
        username: "ada".into(),
        password: Some(password.into()),
        ..Given::default()
    }
}

fn phrase() -> Given {
    Given { kind: "phrase".into(), name: "Wallet".into(), words: Some(PHRASE.into()), ..Given::default() }
}

/// Does what the real server does: takes a change only when it replaces the version it has.
#[derive(Default)]
struct Server {
    place: i64,
    items: BTreeMap<String, (i64, String, i64)>,
}

impl Server {
    fn save(&mut self, change: &Change) -> bool {
        if self.items.get(&change.id).map_or(0, |i| i.0) != change.base {
            return false;
        }
        self.place += 1;
        self.items.insert(change.id.clone(), (change.version, change.sealed.clone(), self.place));
        true
    }

    fn since(&self, place: i64) -> Vec<Incoming> {
        let new = self.items.iter().filter(|(_, i)| i.2 > place);
        new.map(|(id, i)| Incoming { id: id.clone(), version: i.0, sealed: i.1.clone() }).collect()
    }
}

fn sync(store: &mut Store, server: &mut Server, now: u64) -> usize {
    let mut unreadable = 0;
    for _ in 0..5 {
        unreadable += store.receive(&server.since(store.place()), server.place, now).unwrap().unreadable;
        let changes = store.changes(50, 900_000);
        if changes.is_empty() {
            return unreadable;
        }
        for change in changes {
            if server.save(&change) {
                store.sent(&change).unwrap();
            }
        }
    }
    panic!("it never settles");
}

fn names(store: &Store) -> Vec<String> {
    store.list().unwrap().into_iter().map(|l| l.name).collect()
}

fn two() -> (Keys, Store, Store, Server) {
    let keys = Keys::random();
    (keys.clone(), Store::new(keys.vault.clone()), Store::new(keys.vault.clone()), Server::default())
}

#[test]
fn what_is_kept_shows_nothing() {
    let keys = Keys::random();
    let mut store = Store::new(keys.vault.clone());
    let id = store.save(None, &login("GitHub", "hunter2hunter2"), None, 1).unwrap();
    store.save(None, &phrase(), Some(&keys.phrase), 1).unwrap();
    store.set_password_lock(PasswordLock::new(&keys, PASSWORD), 1);
    let copy = store.copy();
    let text = String::from_utf8(copy.clone()).unwrap();
    for secret in ["GitHub", "hunter2", "ada", "winner", "login", "phrase"] {
        assert!(!text.contains(secret), "{secret}");
    }
    let store = Store::open(keys.vault.clone(), &copy).unwrap();
    assert_eq!(names(&store), ["GitHub", "Wallet"]);
    assert_eq!(store.password_lock().unwrap().open(PASSWORD).unwrap().vault.name(), keys.vault.name());
    assert_eq!(store.get(&id).unwrap().field("password").unwrap().as_str(), "hunter2hunter2");
    assert_eq!(Store::open(Keys::random().vault.clone(), &copy).unwrap().list().unwrap_err(), StoreError::Damaged);
}

#[test]
fn a_phrase_needs_its_own_key() {
    let keys = Keys::random();
    let mut store = Store::new(keys.vault.clone());
    assert!(store.save(None, &phrase(), None, 1).is_err());
    let id = store.save(None, &phrase(), Some(&keys.phrase), 1).unwrap();
    assert_eq!(store.words(&id, &keys.phrase).unwrap().words, PHRASE);
    assert!(store.words(&id, &Keys::random().phrase).is_err(), "the vault key alone isn't enough");
    // Everything the page can see without the password.
    let item = store.get(&id).unwrap();
    let seen = format!("{:?}{}", item.view(), serde_json::to_string(&item).unwrap());
    assert!(!seen.contains("winner"));
    assert!(["password", "words", "number", "old 0"].iter().all(|f| item.field(f).is_none()));
    // The name can change without the words.
    let renamed = Given { kind: "phrase".into(), name: "Savings".into(), ..Given::default() };
    store.save(Some(&id), &renamed, None, 2).unwrap();
    assert_eq!(
        (names(&store), store.words(&id, &keys.phrase).unwrap().words.as_str()),
        (vec!["Savings".into()], PHRASE)
    );
}

#[test]
fn devices_agree() {
    let (keys, mut a, mut b, mut server) = two();
    let one = a.save(None, &login("One", "first password"), None, 10).unwrap();
    a.save(None, &phrase(), Some(&keys.phrase), 10).unwrap();
    a.set_password_lock(PasswordLock::new(&keys, PASSWORD), 10);
    b.save(None, &login("Two", "x"), None, 10).unwrap();
    sync(&mut a, &mut server, 11);
    sync(&mut b, &mut server, 11);
    sync(&mut a, &mut server, 11);
    assert_eq!(names(&a), ["One", "Two", "Wallet"]);
    assert_eq!(names(&a), names(&b));
    assert!(b.password_lock().is_some());
    let phrase = b.list().unwrap().into_iter().find(|l| l.kind == "phrase").unwrap();
    assert_eq!(b.words(&phrase.id, &keys.phrase).unwrap().words, PHRASE);

    // Both change the same password. The later one wins and the other isn't lost, even when a clock is wrong.
    a.save(Some(&one), &login("One", "from a"), None, 20).unwrap();
    b.save(Some(&one), &login("One", "from b"), None, 30).unwrap();
    for _ in 0..2 {
        sync(&mut a, &mut server, 31);
        sync(&mut b, &mut server, 31);
    }
    for store in [&a, &b] {
        let item = store.get(&one).unwrap();
        assert_eq!(item.field("password").unwrap().as_str(), "from b");
        let old: Vec<_> =
            (0..item.view().old.len()).map(|n| item.field(&format!("old {n}")).unwrap().to_string()).collect();
        assert!(old.contains(&"from a".into()) && old.contains(&"first password".into()), "{old:?}");
    }

    // Removed here, back there, then gone for good.
    a.remove(&one, 40).unwrap();
    sync(&mut a, &mut server, 40);
    sync(&mut b, &mut server, 40);
    assert_eq!((names(&b), b.trash().unwrap().len()), (vec!["Two".into(), "Wallet".into()], 1));
    b.restore(&one, 41).unwrap();
    sync(&mut b, &mut server, 41);
    sync(&mut a, &mut server, 41);
    assert_eq!(names(&a).len(), 3);
    a.remove(&one, 50).unwrap();
    a.empty_old_trash(51).unwrap();
    assert_eq!(a.trash().unwrap().len(), 1);
    a.empty_old_trash(50 + 31 * 24 * 60 * 60).unwrap();
    sync(&mut a, &mut server, 60);
    sync(&mut b, &mut server, 60);
    assert!(a.trash().unwrap().is_empty() && b.trash().unwrap().is_empty());
    assert_eq!((names(&a).len(), a.unsent(), b.unsent()), (2, 0, 0));
}

#[test]
fn a_change_made_while_sending_is_sent_next_time() {
    let (_, mut a, mut b, mut server) = two();
    let id = a.save(None, &login("One", "1"), None, 1).unwrap();
    let sending = a.changes(50, 900_000);
    a.save(Some(&id), &login("One", "2"), None, 2).unwrap();
    assert!(server.save(&sending[0]));
    a.sent(&sending[0]).unwrap();
    sync(&mut a, &mut server, 3);
    sync(&mut b, &mut server, 3);
    assert_eq!(b.get(&id).unwrap().field("password").unwrap().as_str(), "2");

    // The server took it, but the answer never came back.
    a.save(Some(&id), &login("One", "3"), None, 4).unwrap();
    server.save(&a.changes(50, 900_000)[0]);
    a.save(Some(&id), &login("One", "4"), None, 5).unwrap();
    sync(&mut a, &mut server, 6);
    sync(&mut b, &mut server, 6);
    let item = b.get(&id).unwrap();
    assert_eq!((item.field("password").unwrap().as_str(), item.view().old.len()), ("4", 3));
}

#[test]
fn a_dishonest_server_gets_nowhere() {
    let (keys, mut a, mut b, mut server) = two();
    let one = a.save(None, &login("One", "1"), None, 1).unwrap();
    let two = a.save(None, &login("Two", "2"), None, 1).unwrap();
    a.set_password_lock(PasswordLock::new(&keys, PASSWORD), 1);
    sync(&mut a, &mut server, 1);
    sync(&mut b, &mut server, 1);
    let first = server.items.clone();
    let send = |store: &mut Store, id: &str, version: i64, sealed: &str| {
        let bad = Incoming { id: id.into(), version, sealed: sealed.into() };
        let done = store.receive(&[bad], 99, 2).unwrap();
        (done.unreadable, names(store))
    };
    let whole = (1, vec!["One".to_owned(), "Two".into()]);
    // Two items swapped, an old one passed off as new, one from the password's place, noise, and strange names.
    assert_eq!(send(&mut b, &one, 5, &first[&two].1), whole);
    assert_eq!(send(&mut b, &one, 5, &first[&one].1), whole);
    let lock = &first["00000000000000000000000000000000"].1;
    assert_eq!(send(&mut b, &one, 5, lock), whole);
    assert_eq!(send(&mut b, "00000000000000000000000000000000", 5, &first[&one].1), whole);
    assert_eq!(send(&mut b, &"ab".repeat(16), 1, "AAAA"), whole);
    assert_eq!(send(&mut b, "../../etc", 1, &first[&one].1), whole);
    assert!(b.password_lock().unwrap().open(PASSWORD).is_some());

    // The server goes back in time. The newer item is sent to it again.
    a.save(Some(&one), &login("One", "new"), None, 5).unwrap();
    sync(&mut a, &mut server, 5);
    server.items = first;
    server.items.values_mut().for_each(|i| i.2 = server.place + 1);
    server.place += 1;
    sync(&mut a, &mut server, 6);
    assert_eq!(a.get(&one).unwrap().field("password").unwrap().as_str(), "new");
    let mut c = Store::new(keys.vault.clone());
    sync(&mut c, &mut server, 7);
    assert_eq!(c.get(&one).unwrap().field("password").unwrap().as_str(), "new");
}

#[test]
fn an_item_nobody_understands_yet_is_read_again_later() {
    let (keys, mut a, _, mut server) = two();
    a.save(None, &login("One", "1"), None, 1).unwrap();
    sync(&mut a, &mut server, 1);
    let good = server.items.values().next().unwrap().clone();
    let id = server.items.keys().next().unwrap().clone();
    let mut b = Store::new(keys.vault.clone());
    let bad = Incoming { id: id.clone(), version: good.0, sealed: "AAAA".into() };
    assert_eq!(b.receive(&[bad], 9, 1).unwrap(), Received { changed: false, unreadable: 1 });
    assert_eq!(b.place(), 9);
    let b = Store::open(keys.vault.clone(), &b.copy()).unwrap();
    assert_eq!(b.place(), 0);
}

#[test]
fn changes_come_in_parts() {
    let mut store = Store::new(Keys::random().vault.clone());
    let long = Given { kind: "note".into(), name: "Long".into(), notes: "x".repeat(20_000), ..Given::default() };
    (0..60).for_each(|_| drop(store.save(None, &long, None, 1).unwrap()));
    assert_eq!(store.changes(10, 10_000_000).len(), 10);
    let part = store.changes(50, 900_000);
    assert!(part.len() < 50 && part.iter().map(|c| c.sealed.len()).sum::<usize>() < 900_000);
    assert!(part.iter().all(|c| c.sealed.len() < 33_000), "the server's limit for one item");
    assert_eq!(store.changes(50, 1).len(), 1, "always at least one");
}

#[test]
fn weak_and_shared_passwords_show() {
    let mut store = Store::new(Keys::random().vault.clone());
    let weak = store.save(None, &login("Weak", "password1"), None, 1).unwrap();
    let strong = "correct-Horse-battery-98-staple";
    let same: Vec<_> = ["A", "B"].map(|n| store.save(None, &login(n, strong), None, 1).unwrap()).into();
    store.save(None, &login("Alone", "purple-Monkey-dishwasher-41"), None, 1).unwrap();
    store.save(None, &login("Empty", ""), None, 1).unwrap();
    let (found, mut groups) = store.health().unwrap();
    assert_eq!((found, groups.len()), (vec![weak], 1));
    let mut same = same;
    groups[0].sort();
    same.sort();
    assert_eq!(groups[0], same);
}

#[test]
fn a_backup_brings_everything_back() {
    let keys = Keys::random();
    let mut store = Store::new(keys.vault.clone());
    let id = store.save(None, &login("One", "1"), None, 1).unwrap();
    store.save(Some(&id), &login("One", "2"), None, 2).unwrap();
    store.save(None, &phrase(), Some(&keys.phrase), 1).unwrap();
    let file = make_backup(&store, &keys.phrase, "backup password").unwrap();
    assert!(!String::from_utf8_lossy(&file).contains("One"));

    let backup = is_backup(&file).unwrap();
    assert!(backup.open("wrong").is_err());
    let found = backup.open("backup password").unwrap();
    let other = Keys::random();
    let mut fresh = Store::new(other.vault.clone());
    assert!(is_backup(&file).unwrap().open("backup password").unwrap().save(&mut fresh, None, 3).is_err());
    assert_eq!(found.save(&mut fresh, Some(&other.phrase), 3).unwrap(), 2);
    let lines = fresh.list().unwrap();
    assert_eq!(fresh.get(&lines[0].id).unwrap().field("old 0").unwrap().as_str(), "1");
    assert_eq!(fresh.words(&lines[1].id, &other.phrase).unwrap().words, PHRASE);
    assert!(is_backup(b"{}").is_none() && is_backup(b"name,url").is_none());

    // The plain file leaves phrases out unless someone asks, and can be read again.
    let plain = plain_export(&store, None).unwrap();
    assert!(plain.contains("\"2\"") && !plain.contains("winner"));
    assert!(plain_export(&store, Some(&keys.phrase)).unwrap().contains(PHRASE));
    assert_eq!(read_file(plain.as_bytes(), 1).unwrap().counts().login, 1);
}
