//! Exports from other apps, written the way those apps write them. All values are made up.

#![allow(clippy::unwrap_used)]

use std::io::Write;

use vault_core::*;

fn read(file: &str) -> Vec<View> {
    read_file(file.as_bytes(), 1).unwrap().drafts.iter().map(|d| d.item.view()).collect()
}

fn password(file: &str) -> String {
    read_file(file.as_bytes(), 1).unwrap().drafts[0].item.field("password").unwrap().to_string()
}

#[test]
fn csv_from_every_browser_and_manager() {
    for (from, file) in [
        ("Chrome", "name,url,username,password,note\ngithub.com,https://github.com/login,ada,\"p,\"\"w\",My note\n"),
        (
            "Firefox",
            "\"url\",\"username\",\"password\",\"httpRealm\",\"formActionOrigin\",\"guid\",\"timeCreated\",\"timeLastUsed\",\"timePasswordChanged\"\n\"https://github.com\",\"ada\",\"p,\"\"w\",,\"https://github.com\",\"{1}\",\"1\",\"1\",\"1\"\n",
        ),
        (
            "Safari",
            "Title,URL,Username,Password,Notes,OTPAuth\ngithub.com (ada),https://github.com/,ada,\"p,\"\"w\",,otpauth://totp/x?secret=ABC\n",
        ),
        (
            "LastPass",
            "url,username,password,totp,extra,name,grouping,fav\nhttps://github.com,ada,\"p,\"\"w\",,,GitHub,Work,0\n",
        ),
        (
            "1Password",
            "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nGitHub,https://github.com,ada,\"p,\"\"w\",,false,false,,\n",
        ),
        (
            "KeePass",
            "\"Account\",\"Login Name\",\"Password\",\"Web Site\",\"Comments\"\n\"GitHub\",\"ada\",\"p,\"\"w\",\"https://github.com\",\"\"\n",
        ),
        (
            "Bitwarden",
            "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,GitHub,,,0,https://github.com,ada,\"p,\"\"w\",\n",
        ),
        (
            "NordPass",
            "name,url,additional_urls,username,password,note,cardholdername,cardnumber,cvc,expirydate,zipcode,folder,type\nGitHub,https://github.com,,ada,\"p,\"\"w\",,,,,,,,password\n",
        ),
    ] {
        let found = read(file);
        assert_eq!((found.len(), found[0].kind, found[0].username.as_str()), (1, "login", "ada"), "{from}");
        assert!(found[0].sites[0].starts_with("https://github.com"), "{from}");
        assert_eq!(password(file), "p,\"w", "{from}");
    }
    let found = read_file(
        "Title,URL,Username,Password,Notes,OTPAuth\nx,https://a.example,a,b,,otpauth://totp/x?secret=ABC\n".as_bytes(),
        1,
    );
    assert!(found.unwrap().notes[0].contains("Envi Authenticator"));
}

#[test]
fn csv_keeps_what_has_no_place() {
    let file = "name,url,username,password,note,Security question\r\n,android://abc@com.bank.app/,ada,x,,Rex\r\nWifi,http://sn,,,secret text,\r\n,,,,,\r\n";
    let found = read(file);
    assert_eq!(found.len(), 2);
    assert_eq!((found[0].name.as_str(), found[0].sites.len()), ("com.bank.app", 0));
    assert_eq!(found[0].notes, "Address: android://abc@com.bank.app/\nSecurity question: Rex");
    assert_eq!((found[1].kind, found[1].notes.as_str()), ("note", "secret text"));
    let card = "name,url,username,password,note,cardholdername,cardnumber,cvc,expirydate\nVisa,,,,,Ada L,4242424242424242,123,04/27\n";
    assert_eq!((read(card)[0].kind, read(card)[0].ending.as_str()), ("card", "4242"));
}

#[test]
fn bitwarden_json() {
    let file = r#"{"encrypted":false,"folders":[],"items":[
      {"type":1,"name":"GitHub","notes":null,"fields":[{"name":"Backup code","value":"1234","type":1}],"deletedDate":null,
       "login":{"uris":[{"match":null,"uri":"https://github.com/login"},{"uri":"androidapp://com.github"}],"username":"ada","password":"pw","totp":"ABCD"}},
      {"type":2,"name":"Wifi","notes":"hunter2","secureNote":{"type":0}},
      {"type":3,"name":"Card","notes":null,"card":{"cardholderName":"Ada","brand":"Visa","number":"4242424242424242","expMonth":"4","expYear":"2027","code":"123"}},
      {"type":4,"name":"Me","notes":null,"identity":{"firstName":"Ada","lastName":"Lovelace","email":"ada@example.com","phone":"+44 1","address1":"1 Road","city":"London","passportNumber":"P1"}},
      {"type":5,"name":"Key","notes":null,"sshKey":{"privateKey":"PRIVATE","publicKey":"PUBLIC","keyFingerprint":"F"}},
      {"type":1,"name":"Old","deletedDate":"2026-01-01T00:00:00Z","login":{}}]}"#;
    let found = read_file(file.as_bytes(), 1).unwrap();
    assert_eq!(found.counts(), Counts { login: 1, note: 2, card: 1, phrase: 0, contact: 1 });
    assert_eq!(found.notes.len(), 2);
    let views = read(file);
    assert_eq!(views[0].notes, "Address: androidapp://com.github\nBackup code: 1234");
    assert_eq!(views[2].expiry, "04/27");
    assert_eq!(
        (views[3].address.as_str(), views[3].notes.as_str()),
        ("1 Road\nLondon", "Name: Ada Lovelace\nPassport: P1")
    );
    assert!(views[4].notes.contains("PRIVATE"));
    assert!(read_file(br#"{"encrypted":true,"data":"x"}"#, 1).err().unwrap().contains("locked"));
}

fn zipped(name: &str, text: &str) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
    zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
    zip.write_all(text.as_bytes()).unwrap();
    zip.finish().unwrap().into_inner()
}

#[test]
fn one_password() {
    let file = r#"{"accounts":[{"vaults":[{"items":[
      {"categoryUuid":"001","state":"active","overview":{"title":"GitHub","url":"https://github.com","urls":[{"label":"","url":"https://github.com"},{"url":"https://gist.github.com"}]},
       "details":{"loginFields":[{"value":"ada","designation":"username"},{"value":"pw","designation":"password"}],"notesPlain":"n",
         "sections":[{"title":"","fields":[{"title":"one-time password","id":"TOTP","value":{"totp":"ABC"}},{"title":"PIN","id":"x","value":{"concealed":"99"}}]}]}},
      {"categoryUuid":"115","state":"active","overview":{"title":"Ledger"},"details":{"sections":[{"fields":[
         {"title":"recovery phrase","id":"recoveryPhrase","value":{"concealed":"legal winner thank year wave sausage worth useful legal winner thank yellow"}},
         {"title":"wallet address","id":"walletAddress","value":{"string":"0xabc"}}]}]}},
      {"categoryUuid":"002","state":"archived","overview":{"title":"Card"},"details":{"sections":[{"fields":[
         {"title":"number","id":"ccnum","value":{"creditCardNumber":"4242424242424242"}},{"title":"expiry date","id":"expiry","value":{"monthYear":202704}}]}]}},
      {"categoryUuid":"005","state":"active","overview":{"title":"Safe"},"details":{"password":"only"}},
      {"categoryUuid":"004","state":"active","overview":{"title":"Ada"},"details":{"sections":[{"fields":[
         {"title":"birth date","id":"birthdate","value":{"date":0}},{"title":"address","id":"address","value":{"address":{"street":"1 Road","city":"London","country":"gb","zip":"","state":""}}},
         {"title":"email","id":"email","value":{"email":{"email_address":"ada@example.com","provider":null}}}]}]}}]}]}]}"#;
    let found = read_file(&zipped("export.data", file), 1).unwrap();
    assert_eq!(found.counts(), Counts { login: 2, note: 0, card: 1, phrase: 1, contact: 1 });
    let views: Vec<_> = found.drafts.iter().map(|d| d.item.view()).collect();
    assert_eq!((views[0].sites.len(), views[0].notes.as_str()), (2, "n\nPIN: 99"));
    assert_eq!((views[1].count, views[1].addresses.len()), (12, 1));
    assert!(found.drafts[1].words.as_ref().unwrap().words.starts_with("legal"));
    assert_eq!(views[2].expiry, "04/27");
    assert_eq!(
        (views[4].address.as_str(), views[4].birthday.as_str(), views[4].emails.len()),
        ("1 Road\nLondon\ngb", "1970-01-01", 1)
    );
    assert!(found.notes[0].starts_with("1 two-step"));
}

#[test]
fn proton_pass() {
    let file = r#"{"version":"1.0","vaults":{"a":{"name":"Personal","items":[
      {"state":1,"aliasEmail":null,"data":{"metadata":{"name":"GitHub","note":""},"extraFields":[{"fieldName":"Hint","type":"text","data":{"content":"dog"}}],"type":"login",
        "content":{"itemEmail":"ada@example.com","itemUsername":"ada","password":"pw","urls":["https://github.com/"],"totpUri":""}}},
      {"state":1,"data":{"metadata":{"name":"Card","note":""},"extraFields":[],"type":"creditCard","content":{"cardholderName":"Ada","number":"4242424242424242","verificationNumber":"123","expirationDate":"2027-04","pin":"1"}}},
      {"state":2,"data":{"metadata":{"name":"Old","note":""},"type":"note","content":{}}}]}}}"#;
    let found = read_file(&zipped("Proton Pass/data.json", file), 1).unwrap();
    assert_eq!(found.counts(), Counts { login: 1, card: 1, ..Counts::default() });
    let views: Vec<_> = found.drafts.iter().map(|d| d.item.view()).collect();
    assert_eq!((views[0].username.as_str(), views[0].notes.as_str()), ("ada", "Hint: dog\nEmail: ada@example.com"));
    assert_eq!(views[1].expiry, "04/27");
    assert!(read_file(&zipped("Proton Pass/data.pgp", "x"), 1).err().unwrap().contains("locked"));
}

#[test]
fn contacts_from_a_phone() {
    let file = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Lovelace;Ada;;;\r\nFN:Ada Lovelace\r\nORG:Engines\\, Ltd;\r\nitem1.TEL;type=CELL:+44 1\r\nTEL:tel:+44-2\r\nEMAIL;type=INTERNET:ada@exam\r\n ple.com\r\nADR;type=HOME:;;1 Road;London;;N1;UK\r\nBDAY:1815-12-10\r\nNOTE:Line one\\nLine two\r\nPHOTO:abc\r\nEND:VCARD\r\nBEGIN:VCARD\r\nN:Turing;Alan;;;\r\nEND:VCARD\r\nBEGIN:VCARD\r\nEND:VCARD\r\n";
    let views = read(file);
    assert_eq!(views.len(), 2);
    let ada = &views[0];
    assert_eq!((ada.name.as_str(), ada.phones.len(), ada.emails[0].as_str()), ("Ada Lovelace", 2, "ada@example.com"));
    assert_eq!(
        (ada.address.as_str(), ada.notes.as_str()),
        ("1 Road\nLondon\nN1\nUK", "Line one\nLine two\nCompany: Engines, Ltd")
    );
    assert_eq!(views[1].name, "Alan Turing");
}

#[test]
fn says_what_to_do_with_other_files() {
    for file in ["", "hello", "name,url\na,b\n", "{}", "[]", "{", "PK\u{3}\u{4}x", "password\n"] {
        assert!(read_file(file.as_bytes(), 1).is_err(), "{file}");
    }
    assert!(read_file(&[0x03, 0xd9, 0xa2, 0x9a, 1], 1).err().unwrap().contains("KeePass"));
    assert!(read_file(&[0xff, 0xfe], 1).is_err());
    assert!(read_file(&zipped("other.txt", "x"), 1).is_err());
}

#[test]
fn importing_twice_adds_nothing() {
    let keys = Keys::random();
    let mut store = Store::new(keys.vault.clone());
    let file = "name,url,username,password\nGitHub,https://github.com/login,ada,pw\nGitHub,https://github.com,bob,pw\n";
    let take = |store: &mut Store, file: &str| {
        let mut found = read_file(file.as_bytes(), 1).unwrap();
        found.skip_known(store).unwrap();
        let notes = found.notes.clone();
        (found.save(store, None, 1).unwrap(), notes)
    };
    assert_eq!(take(&mut store, file).0, 2);
    let (added, notes) = take(&mut store, &file.replace("bob", "eve"));
    assert_eq!((added, notes), (1, vec!["1 already here, left out.".into()]));
}

#[test]
fn a_file_made_to_hurt_does_not() {
    // Small when packed, huge when unpacked.
    let started = std::time::Instant::now();
    assert!(read_file(&zipped("export.data", &" ".repeat(90_000_000)), 1).is_err());
    assert!(read_file("[".repeat(3_000_000).as_bytes(), 1).is_err());
    assert!(started.elapsed().as_secs() < 20);
    // Nothing that a click could run.
    for bad in ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "https://good.example@evil.example"] {
        for view in read(&format!("name,url,username,password\nx,\"{bad}\",a,b\n")) {
            assert!(view.sites.is_empty(), "{bad} became {:?}", view.sites);
        }
    }
}

#[test]
fn a_backup_from_someone_else_is_checked_like_any_file() {
    let keys = Keys::random();
    let mut store = Store::new(keys.vault.clone());
    let mut found = read_file(b"name,url,username,password\nx,https://a.example,a,b\n", 1).unwrap();
    let json = serde_json::json!({ "type": "login", "name": "x", "username": "", "password": "p", "sites": ["javascript:alert(1)", "https://ok.example"] });
    found.drafts[0].item = serde_json::from_value(json).unwrap();
    found.save(&mut store, None, 1).unwrap();
    let file = make_backup(&store, &keys.phrase, "a backup password").unwrap();
    let opened = is_backup(&file).unwrap().open("a backup password").unwrap();
    assert_eq!(opened.drafts[0].item.view().sites, ["https://ok.example"]);
}
