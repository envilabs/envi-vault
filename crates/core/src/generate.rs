//! New passwords, how strong a password is, and whether a secret phrase was typed right.

use bip39::{Language, Mnemonic};
use serde::Serialize;
use zeroize::Zeroizing;

use crate::keys::random;

const SMALL: &str = "abcdefghijkmnopqrstuvwxyz";
const BIG: &str = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS: &str = "23456789";
const SIGNS: &str = "!@#$%&*-_=+?";

/// A number below `end`, each equally likely.
fn below(end: usize) -> usize {
    let end = end as u32;
    let fair = u32::MAX - u32::MAX % end;
    loop {
        let drawn = u32::from_le_bytes(random());
        if drawn < fair {
            return (drawn % end) as usize;
        }
    }
}

/// Random letters, with at least one of each kind that is on. Letters that look alike are left out.
pub fn password(length: usize, digits: bool, signs: bool) -> Zeroizing<String> {
    let length = length.clamp(8, 100);
    let mut kinds = vec![SMALL, BIG];
    kinds.extend(digits.then_some(DIGITS));
    kinds.extend(signs.then_some(SIGNS));
    let all: Vec<char> = kinds.iter().flat_map(|kind| kind.chars()).collect();
    // Trying again until every kind is there keeps all such passwords equally likely.
    loop {
        let made: Zeroizing<String> = Zeroizing::new((0..length).map(|_| all[below(all.len())]).collect());
        if kinds.iter().all(|kind| made.contains(|letter| kind.contains(letter))) {
            return made;
        }
    }
}

/// Random words, easier to type and remember. Each adds 11 bits.
pub fn passphrase(words: usize) -> Zeroizing<String> {
    let list = Language::English.word_list();
    Zeroizing::new((0..words.clamp(4, 12)).map(|_| list[below(list.len())]).collect::<Vec<_>>().join("-"))
}

/// 0 is guessed at once, 4 not in a lifetime. `known` are words a guesser would try first, such as the person's name.
pub fn strength(password: &str, known: &[&str]) -> u8 {
    // Guessing time stops growing long before this, but the work to measure it doesn't.
    let start: Zeroizing<String> = Zeroizing::new(password.chars().take(100).collect());
    zxcvbn::zxcvbn(&start, known).score().into()
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum PhraseCheck {
    /// The words fit together, so there is no typing mistake.
    Good,
    /// This word isn't in the list wallets use. The first word is number 1.
    Unknown { number: usize },
    /// All words are known, but they don't fit together.
    Mistake,
    /// Not a number of words that this check knows.
    Count { count: usize },
}

/// Checks a phrase against the standard most wallets use (BIP39, English).
pub fn check_phrase(text: &str) -> PhraseCheck {
    let words: Vec<_> = text.split_whitespace().collect();
    if let Some(at) = words.iter().position(|word| Language::English.find_word(word).is_none()) {
        return PhraseCheck::Unknown { number: at + 1 };
    }
    if !matches!(words.len(), 12 | 15 | 18 | 21 | 24) {
        return PhraseCheck::Count { count: words.len() };
    }
    match Mnemonic::parse_in_normalized(Language::English, text) {
        Ok(_) => PhraseCheck::Good,
        Err(_) => PhraseCheck::Mistake,
    }
}

pub(crate) fn card_kind(number: &str) -> &'static str {
    let prefix = |digits: usize| number.get(..digits).and_then(|part| part.parse::<u32>().ok()).unwrap_or(0);
    match (prefix(1), prefix(2), prefix(4)) {
        (4, ..) => "Visa",
        (_, 51..=55, _) | (_, _, 2221..=2720) => "Mastercard",
        (_, 34 | 37, _) => "Amex",
        (_, _, 5060 | 5061 | 5078 | 5079 | 6500) => "Verve",
        (_, 65, _) | (_, _, 6011) => "Discover",
        (_, 62, _) => "UnionPay",
        (_, 35, _) => "JCB",
        _ => "Card",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_have_what_was_asked_for() {
        for _ in 0..200 {
            let made = password(20, true, true);
            assert_eq!(made.len(), 20);
            assert!([SMALL, BIG, DIGITS, SIGNS].iter().all(|kind| made.contains(|letter| kind.contains(letter))));
        }
        assert!(!password(20, false, false).contains(|letter| DIGITS.contains(letter) || SIGNS.contains(letter)));
        assert_eq!((password(1, true, true).len(), password(9999, true, true).len()), (8, 100));
        assert_ne!(password(20, true, true), password(20, true, true));
        assert_eq!(passphrase(6).split('-').count(), 6);
    }

    #[test]
    fn every_number_is_equally_likely() {
        let mut seen = [0; 10];
        (0..20_000).for_each(|_| seen[below(10)] += 1);
        assert!(seen.iter().all(|n| (1700..2300).contains(n)), "{seen:?}");
    }

    #[test]
    fn strength_knows_common_and_personal_passwords() {
        assert_eq!(strength("password123", &[]), 0);
        assert!(strength("lovelaceada1", &["ada", "lovelace"]) < 3);
        assert_eq!(strength(&passphrase(6), &[]), 4);
        assert_eq!(strength(&"a".repeat(1_000_000), &[]), strength(&"a".repeat(100), &[]));
    }

    #[test]
    fn typing_mistakes_in_phrases_show() {
        let good = "legal winner thank year wave sausage worth useful legal winner thank yellow";
        assert_eq!(check_phrase(good), PhraseCheck::Good);
        assert_eq!(check_phrase(&good.replace("yellow", "year")), PhraseCheck::Mistake);
        assert_eq!(check_phrase(&good.replace("winner", "winer")), PhraseCheck::Unknown { number: 2 });
        assert_eq!(check_phrase("legal winner"), PhraseCheck::Count { count: 2 });
        assert_eq!(check_phrase(""), PhraseCheck::Count { count: 0 });
    }

    #[test]
    fn cards_are_named() {
        assert_eq!(
            ["4242", "5555", "2221", "3782", "5061", ""].map(card_kind),
            ["Visa", "Mastercard", "Mastercard", "Amex", "Verve", "Card"]
        );
    }
}
