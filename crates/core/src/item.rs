//! What people keep: passwords, notes, cards, secret phrases and contacts.
//!
//! The page gets a `View`, which says that a password is there but not what it is. It asks for one protected value at a
//! time, with `Item::field`.

use serde::{Deserialize, Serialize};
use url::Url;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::generate::card_kind;

/// What fits in one item, written down. The server refuses more.
pub(crate) const LARGEST: usize = 24 * 1024;
const OLD_PASSWORDS: usize = 10;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Item {
    pub name: String,
    #[serde(default)]
    pub notes: String,
    #[serde(flatten)]
    pub body: Body,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Body {
    Login {
        username: String,
        password: String,
        sites: Vec<String>,
        /// Newest first.
        #[serde(default)]
        old: Vec<Old>,
    },
    /// Its text is in `notes`.
    Note,
    Card {
        holder: String,
        number: String,
        expiry: String,
        code: String,
        pin: String,
    },
    Phrase {
        /// The words, locked a second time with the phrase key.
        sealed: String,
        count: usize,
        addresses: Vec<String>,
    },
    Contact {
        phones: Vec<String>,
        emails: Vec<String>,
        address: String,
        birthday: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Old {
    pub password: String,
    /// When it was replaced, in seconds since 1970.
    pub until: u64,
}

/// The words of a phrase, before they are locked. Many wallets allow an extra passphrase.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct Words {
    pub words: String,
    #[serde(default)]
    pub passphrase: String,
}

/// What someone typed. A protected value that is missing stays as it was.
#[derive(Clone, Default, Deserialize, Zeroize)]
#[serde(default, rename_all = "camelCase")]
pub struct Given {
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub notes: String,
    pub username: String,
    pub password: Option<String>,
    pub sites: Vec<String>,
    pub holder: String,
    pub number: Option<String>,
    pub expiry: String,
    pub code: Option<String>,
    pub pin: Option<String>,
    pub words: Option<String>,
    pub passphrase: Option<String>,
    pub addresses: Vec<String>,
    pub phones: Vec<String>,
    pub emails: Vec<String>,
    pub address: String,
    pub birthday: String,
}

impl Given {
    /// The words, when they are new. `None` when nobody touched them.
    pub fn new_words(&self) -> Option<Words> {
        let words = self.words.as_ref()?;
        Some(Words { words: tidy_words(words), passphrase: self.passphrase.clone().unwrap_or_default() })
    }
}

/// One line in the list.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub name: String,
    pub about: String,
    /// What else search looks at. Never a protected value or a note.
    pub words: String,
    pub site: Option<String>,
}

/// One open item, with protected values left out.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub name: String,
    pub notes: String,
    pub username: String,
    pub sites: Vec<String>,
    pub holder: String,
    pub expiry: String,
    pub addresses: Vec<String>,
    pub phones: Vec<String>,
    pub emails: Vec<String>,
    pub address: String,
    pub birthday: String,
    /// The protected values that are there.
    pub has: Vec<&'static str>,
    /// When each old password was replaced.
    pub old: Vec<u64>,
    /// The end of a card number.
    pub ending: String,
    pub card: &'static str,
    /// How many words a phrase has.
    pub count: usize,
}

impl Item {
    pub fn kind(&self) -> &'static str {
        match self.body {
            Body::Login { .. } => "login",
            Body::Note => "note",
            Body::Card { .. } => "card",
            Body::Phrase { .. } => "phrase",
            Body::Contact { .. } => "contact",
        }
    }

    /// Makes an item from what someone typed, on top of the one that was there. `sealed` is a phrase that was just
    /// locked, with its number of words.
    pub fn from_given(
        given: &Given,
        before: Option<&Item>,
        sealed: Option<(String, usize)>,
        now: u64,
    ) -> Result<Self, String> {
        if before.is_some_and(|b| b.kind() != given.kind) {
            return Err("An item can't change into another kind.".into());
        }
        let before = before.map(|b| &b.body);
        let body = match given.kind.as_str() {
            "login" => {
                let (was, mut old) = match before {
                    Some(Body::Login { password, old, .. }) => (password.as_str(), old.clone()),
                    _ => ("", vec![]),
                };
                let password = given.password.clone().unwrap_or_else(|| was.into());
                if password != was && !was.is_empty() {
                    old.insert(0, Old { password: was.into(), until: now });
                    old.truncate(OLD_PASSWORDS);
                }
                let sites = given.sites.iter().filter(|s| !s.trim().is_empty());
                let sites = sites.map(|s| site(s).ok_or_else(|| format!("\"{}\" isn't a website address.", s.trim())));
                Body::Login { username: line(&given.username), password, sites: sites.collect::<Result<_, _>>()?, old }
            }
            "note" => Body::Note,
            "card" => {
                let was = |which: fn(&Body) -> &str| before.map(which).unwrap_or_default().to_owned();
                let digits = |s: &String| s.chars().filter(char::is_ascii_digit).collect::<String>();
                let number = given.number.as_ref().map(digits);
                Body::Card {
                    holder: line(&given.holder),
                    number: number
                        .unwrap_or_else(|| was(|b| if let Body::Card { number, .. } = b { number } else { "" })),
                    expiry: line(&given.expiry),
                    code: given
                        .code
                        .clone()
                        .unwrap_or_else(|| was(|b| if let Body::Card { code, .. } = b { code } else { "" })),
                    pin: given
                        .pin
                        .clone()
                        .unwrap_or_else(|| was(|b| if let Body::Card { pin, .. } = b { pin } else { "" })),
                }
            }
            "phrase" => {
                let (sealed, count) = match (sealed, before) {
                    (Some(new), _) => new,
                    (None, Some(Body::Phrase { sealed, count, .. })) => (sealed.clone(), *count),
                    _ => return Err("Type the words first.".into()),
                };
                Body::Phrase { sealed, count, addresses: lines(&given.addresses) }
            }
            "contact" => Body::Contact {
                phones: lines(&given.phones),
                emails: lines(&given.emails),
                address: given.address.trim().into(),
                birthday: line(&given.birthday),
            },
            _ => return Err("That kind of item isn't known here.".into()),
        };
        let mut item = Self { name: line(&given.name), notes: given.notes.trim_end().into(), body };
        if item.name.is_empty() {
            item.name = item.usual_name().ok_or("Give it a name first.")?;
        }
        item.check()?;
        Ok(item)
    }

    /// Refuses what the server would.
    pub(crate) fn check(&self) -> Result<(), String> {
        let size = Zeroizing::new(serde_json::to_vec(self).expect("an item is always valid JSON")).len();
        if size > LARGEST - 200 {
            Err("That's too long to keep in one item. Split it into two.".into())
        } else {
            Ok(())
        }
    }

    fn usual_name(&self) -> Option<String> {
        let name = match &self.body {
            Body::Login { sites, username, .. } => sites.first().map(|s| host(s)).or(Some(username.clone())),
            Body::Note => {
                self.notes.lines().map(str::trim).find(|l| !l.is_empty()).map(|l| l.chars().take(60).collect())
            }
            Body::Card { number, .. } => (!number.is_empty()).then(|| card_kind(number).to_owned()),
            Body::Phrase { .. } => Some("Wallet".into()),
            Body::Contact { emails, phones, .. } => emails.first().or(phones.first()).cloned(),
        };
        name.filter(|n| !n.is_empty())
    }

    /// One protected value, or nothing when it isn't there.
    pub fn field(&self, which: &str) -> Option<Zeroizing<String>> {
        let value = match (&self.body, which) {
            (Body::Login { password, .. }, "password") => password,
            (Body::Login { old, .. }, _) => &old.get(which.strip_prefix("old ")?.parse::<usize>().ok()?)?.password,
            (Body::Card { number, .. }, "number") => number,
            (Body::Card { code, .. }, "code") => code,
            (Body::Card { pin, .. }, "pin") => pin,
            _ => return None,
        };
        (!value.is_empty()).then(|| Zeroizing::new(value.clone()))
    }

    pub fn line(&self, id: String) -> Line {
        let (mut words, mut place) = (vec![], None);
        let about = match &self.body {
            Body::Login { username, sites, .. } => {
                words.extend(sites.iter().map(|s| host(s)));
                place = sites.first().map(|s| host(s));
                if username.is_empty() { place.clone().unwrap_or_default() } else { username.clone() }
            }
            Body::Note => "Note".into(),
            Body::Card { number, holder, .. } => {
                words.push(holder.clone());
                if number.is_empty() {
                    "Card".into()
                } else {
                    format!("{} ending {}", card_kind(number), ending(number))
                }
            }
            Body::Phrase { count, .. } => format!("{count} words"),
            Body::Contact { phones, emails, .. } => {
                words.extend(phones.iter().chain(emails).cloned());
                emails.first().or(phones.first()).cloned().unwrap_or_else(|| "Contact".into())
            }
        };
        Line { id, kind: self.kind(), name: self.name.clone(), words: words.join(" "), about, site: place }
    }

    pub fn view(&self) -> View {
        let mut view =
            View { kind: self.kind(), name: self.name.clone(), notes: self.notes.clone(), ..View::default() };
        view.has = ["password", "number", "code", "pin"].into_iter().filter(|f| self.field(f).is_some()).collect();
        match &self.body {
            Body::Login { username, sites, old, .. } => {
                (view.username, view.sites) = (username.clone(), sites.clone());
                view.old = old.iter().map(|o| o.until).collect();
            }
            Body::Note => {}
            Body::Card { holder, expiry, number, .. } => {
                (view.holder, view.expiry) = (holder.clone(), expiry.clone());
                (view.ending, view.card) = (ending(number), card_kind(number));
            }
            Body::Phrase { count, addresses, .. } => (view.count, view.addresses) = (*count, addresses.clone()),
            Body::Contact { phones, emails, address, birthday } => {
                (view.phones, view.emails) = (phones.clone(), emails.clone());
                (view.address, view.birthday) = (address.clone(), birthday.clone());
            }
        }
        view
    }

    /// Two devices changed this at once and this side won. Keeps the other side's password too, so nobody is locked out
    /// of a site. True when something was added.
    pub(crate) fn keep_password_of(&mut self, loser: &Item, now: u64) -> bool {
        let (Body::Login { password, old, .. }, Body::Login { password: lost, .. }) = (&mut self.body, &loser.body)
        else {
            return false;
        };
        if lost.is_empty() || lost == password || old.iter().any(|o| o.password == *lost) {
            return false;
        }
        old.insert(0, Old { password: lost.clone(), until: now });
        old.truncate(OLD_PASSWORDS);
        true
    }
}

fn line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn lines(given: &[String]) -> Vec<String> {
    given.iter().map(|l| line(l)).filter(|l| !l.is_empty()).collect()
}

/// Words in lower case with single spaces, whatever numbers or line breaks came with them.
pub(crate) fn tidy_words(text: &str) -> String {
    // A private key instead of words. Its capitals matter.
    if text.split_whitespace().count() == 1 {
        return text.trim().into();
    }
    let word = |w: &str| {
        let w = w.trim_matches(|c: char| c == ',' || c == '.' || c == ')' || c == ':');
        (!w.is_empty() && !w.chars().all(|c| c.is_ascii_digit())).then(|| w.to_lowercase())
    };
    // "1.abandon" and "1. abandon" both happen.
    let text = text.replace([',', ';', '.', ')'], " ");
    text.split_whitespace().filter_map(word).collect::<Vec<_>>().join(" ")
}

fn ending(number: &str) -> String {
    number.get(number.len().saturating_sub(4)..).unwrap_or_default().into()
}

/// Reads a website the way people type it. Only web pages: anything else could run code when it is clicked.
pub fn site(text: &str) -> Option<String> {
    let text = text.trim();
    let url = match Url::parse(text) {
        Ok(url) if matches!(url.scheme(), "http" | "https") => url,
        // "localhost:3000" reads as a scheme too.
        Ok(_) if text.contains("://") => return None,
        _ => Url::parse(&format!("https://{text}")).ok()?,
    };
    let host = url.host_str()?;
    if !url.username().is_empty() || !(host.contains('.') || host == "localhost" || host.starts_with('[')) {
        return None;
    }
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    // What comes after "?" can hold a sign-in, and is never needed to find the site again.
    Some(format!("{}://{host}{port}{}", url.scheme(), url.path().trim_end_matches('/')))
}

/// "https://www.github.com/login" is "github.com".
pub(crate) fn host(site: &str) -> String {
    let host = Url::parse(site).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_else(|| site.into());
    host.strip_prefix("www.").map(str::to_owned).unwrap_or(host)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn login(password: Option<&str>) -> Given {
        Given {
            kind: "login".into(),
            username: " ada ".into(),
            password: password.map(Into::into),
            sites: vec!["www.github.com/login?token=1".into(), " ".into()],
            ..Given::default()
        }
    }

    #[test]
    fn a_password_is_kept_replaced_and_remembered() {
        let first = Item::from_given(&login(Some("first-pw")), None, None, 1).unwrap();
        assert_eq!((first.name.as_str(), first.kind()), ("github.com", "login"));
        let view = first.view();
        assert_eq!((view.sites, view.has), (vec!["https://www.github.com/login".to_owned()], vec!["password"]));
        assert!(!serde_json::to_string(&first.view()).unwrap().contains("first-pw"));
        assert!(!serde_json::to_string(&first.line("x".into())).unwrap().contains("first-pw"));

        let same = Item::from_given(&login(None), Some(&first), None, 2).unwrap();
        assert_eq!(same, first);
        let second = Item::from_given(&login(Some("two")), Some(&first), None, 3).unwrap();
        assert_eq!(*second.field("password").unwrap(), "two");
        assert_eq!((second.view().old, second.field("old 0").unwrap().as_str()), (vec![3], "first-pw"));
        assert!(second.field("old 1").is_none() && second.field("number").is_none());

        let mut winner = first.clone();
        assert!(winner.keep_password_of(&second, 4));
        assert!(!winner.keep_password_of(&second, 5), "only once");
        assert_eq!(*winner.field("old 0").unwrap(), "two");
    }

    #[test]
    fn only_websites_are_websites() {
        for (typed, kept) in [
            ("github.com", Some("https://github.com")),
            ("http://router.local/", Some("http://router.local")),
            ("localhost:3000", Some("https://localhost:3000")),
            ("https://bank.example/a/?s=1#x", Some("https://bank.example/a")),
            ("javascript:alert(1)", None),
            ("data:text/html,hi", None),
            ("javascript://github.com/%0aalert(1)", None),
            ("https://github.com@evil.example", None),
            ("hello", None),
            ("", None),
        ] {
            assert_eq!(site(typed).as_deref(), kept, "{typed}");
        }
        assert!(
            Item::from_given(&Given { sites: vec!["javascript:alert(1)".into()], ..login(None) }, None, None, 0)
                .is_err()
        );
    }

    #[test]
    fn cards_notes_and_contacts() {
        let card = Given {
            kind: "card".into(),
            number: Some("4242 4242-4242 4242".into()),
            code: Some("123".into()),
            ..Given::default()
        };
        let card = Item::from_given(&card, None, None, 0).unwrap();
        assert_eq!(*card.field("number").unwrap(), "4242424242424242");
        assert_eq!(
            (card.name.as_str(), card.view().ending.as_str(), card.view().has),
            ("Visa", "4242", vec!["number", "code"])
        );
        assert_eq!(card.line(String::new()).about, "Visa ending 4242");
        let kept = Item::from_given(
            &Given { kind: "card".into(), name: "Visa".into(), ..Given::default() },
            Some(&card),
            None,
            0,
        );
        assert_eq!(*kept.unwrap().field("code").unwrap(), "123");

        let note = Given { kind: "note".into(), notes: "\nWifi\nhunter2".into(), ..Given::default() };
        assert_eq!(Item::from_given(&note, None, None, 0).unwrap().name, "Wifi");
        assert!(Item::from_given(&Given { notes: "x".repeat(LARGEST), ..note }, None, None, 0).is_err());

        let contact =
            Given { kind: "contact".into(), emails: vec!["ada@example.com".into(), "".into()], ..Given::default() };
        let contact = Item::from_given(&contact, None, None, 0).unwrap();
        assert_eq!((contact.name.as_str(), contact.view().emails.len()), ("ada@example.com", 1));
        assert!(
            Item::from_given(&Given { kind: "contact".into(), ..Given::default() }, None, None, 0).is_err(),
            "no name"
        );
        assert!(Item::from_given(&Given { kind: "note".into(), ..Given::default() }, Some(&contact), None, 0).is_err());
    }

    #[test]
    fn words_are_tidied() {
        assert_eq!(tidy_words("1. Abandon\n2.ability, 3) able"), "abandon ability able");
        assert_eq!(tidy_words(" 5Kb8kLf9zgWQ "), "5Kb8kLf9zgWQ");
    }
}
