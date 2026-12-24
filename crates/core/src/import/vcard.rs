//! Contacts from a phone or an address book, in the vCard format (.vcf).

use super::{Found, Reading};
use crate::item::Given;

/// Undoes the format's escapes, and splits where `by` stands without one.
fn split(text: &str, by: char) -> Vec<String> {
    let (mut parts, mut letters) = (vec![String::new()], text.chars());
    while let Some(c) = letters.next() {
        let part = parts.last_mut().expect("there is always one");
        match c {
            '\\' => match letters.next() {
                Some('n' | 'N') => part.push('\n'),
                Some(other) => part.push(other),
                None => {}
            },
            c if c == by => parts.push(String::new()),
            c => part.push(c),
        }
    }
    parts
}

pub(super) fn read(text: &str, mut reading: Reading) -> Result<Found, String> {
    // A long line goes on in the next one, which then starts with a space.
    let text = text.replace("\r\n", "\n").replace("\n ", "").replace("\n\t", "");
    let mut given = Given::default();
    let mut extra = vec![];
    for line in text.lines() {
        let Some((name, value)) = line.split_once(':') else { continue };
        // "item1.TEL;type=CELL" is a phone number.
        let name = name.split(';').next().unwrap_or(name);
        let name = name.rsplit('.').next().unwrap_or(name).to_ascii_uppercase();
        let plain = || split(value, '\0').remove(0);
        match name.as_str() {
            "BEGIN" => {
                given = Given { kind: "contact".into(), ..Given::default() };
                extra = vec![];
            }
            "FN" => given.name = plain(),
            "N" if given.name.is_empty() => {
                // Family name; given name; middle names; before; after.
                let parts = split(value, ';');
                let order = [3, 1, 2, 0, 4].into_iter().filter_map(|i| parts.get(i)).filter(|p| !p.is_empty());
                given.name = order.cloned().collect::<Vec<_>>().join(" ");
            }
            "TEL" => given.phones.push(plain().trim_start_matches("tel:").into()),
            "EMAIL" => given.emails.push(plain()),
            "ADR" => {
                let address =
                    split(value, ';').into_iter().filter(|p| !p.trim().is_empty()).collect::<Vec<_>>().join("\n");
                if given.address.is_empty() { given.address = address } else { extra.push(("Address".into(), address)) }
            }
            "BDAY" => given.birthday = plain(),
            "NOTE" => given.notes = plain(),
            "ORG" => extra.push(("Company".into(), split(value, ';').join(" ").trim().into())),
            "TITLE" => extra.push(("Job".into(), plain())),
            "URL" => extra.push(("Website".into(), plain())),
            "END" => reading.add(std::mem::take(&mut given), std::mem::take(&mut extra)),
            _ => {}
        }
    }
    reading.done()
}
