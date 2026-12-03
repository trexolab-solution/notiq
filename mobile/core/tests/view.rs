//! What the phone shows of a vault: nothing secret until it is asked for by name.

use notiq_core::vault_db::{now_ms, Db};
use notiq_core::view::{detail, items, value_of};
use serde_json::json;

/// Values that must only ever come out of `value_of`.
const HIDDEN: [&str; 9] = ["PW-hunter2-x", "TOTPSECRETGEZDGNBV", "CUSTOM-SECRET-77", "CODE-aaaa-1111", "4111111111119876", "CVV-934", "PRIVATE-KEY-BODY", "KEYFILE-BODY-5", "API-TOKEN-zzz"];

fn vault() -> Db {
    let mut db = Db::new();
    db.device = "a".repeat(32);
    let login = json!({"v":1,"kind":"login","title":"Mail","url":"https://mail.example.com/inbox","urls":["accounts.example.org"],
        "username":"me@example.com","password":HIDDEN[0],"totp":"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ","notes":"work mail",
        "custom":[{"label":"Recovery email","value":"other@example.com","secret":false},{"label":"Answer","value":HIDDEN[2],"secret":true}],
        "recovery":[{"code":HIDDEN[3],"used":true}],"passkeys":[{"rpId":"mail.example.com","userName":"me@example.com","created":1700000000000i64,"credentialId":"CRED-ID-1","userHandle":"HANDLE-1","key":"PASSKEY-PRIVATE"},
            {"key":"PASSKEY-PRIVATE"}]});
    db.put("Work/Mail.nqv", "login", &login.to_string()).unwrap();
    let card = json!({"v":1,"kind":"card","title":"","fields":{"cardholder":"A B","number":HIDDEN[4],"cvv":HIDDEN[5],"expiry":"12/30"}});
    db.put("Card.nqv", "card", &card.to_string()).unwrap();
    let ssh = json!({"v":1,"kind":"ssh","fields":{"host":"box.example.net","username":"root","privateKey":HIDDEN[6],
        "keyFiles": json!([{"id":"1","name":"deploy.pem","size":3,"value":HIDDEN[7]}]).to_string(),"auth":"key"}});
    db.put("Server.nqv", "ssh", &ssh.to_string()).unwrap();
    db.put("api.nqv", "secret", &json!({"fields":{"service":"Acme","key":HIDDEN[8]}}).to_string()).unwrap();
    db.put("Diary.nqv", "md", "dear diary").unwrap();
    db.put("broken.nqv", "login", r#"{"password":"PW-hunter2-x" oops"#).unwrap();
    db.put("gone.nqv", "md", "deleted note").unwrap();
    db.put("binned.nqv", "md", "binned note").unwrap();
    db.trash("gone.nqv").unwrap();
    db.empty_trash(); // gone for good
    db.trash("binned.nqv").unwrap();
    db
}

fn id_of(db: &Db, title: &str) -> String {
    items(db).into_iter().find(|i| i.title == title).unwrap_or_else(|| panic!("no {title}")).id
}

#[test]
fn databases_clouds_licences_and_wallets_keep_their_secrets_until_asked() {
    let cases: [(&str, &[&str], &str); 4] = [
        ("database", &["password", "connectionString"], "host"),
        ("cloud", &["password", "secretAccessKey"], "provider"),
        ("license", &["licenseKey"], "product"),
        ("wallet", &["seedPhrase", "privateKey", "password", "passphrase"], "network"),
    ];
    let mut db = Db::new();
    db.device = "a".repeat(32);
    for (kind, secrets, shown) in cases {
        let mut fields = serde_json::Map::new();
        fields.insert(shown.into(), json!(format!("shown-{kind}")));
        for key in secrets {
            fields.insert((*key).into(), json!(format!("HIDDEN-{kind}-{key}")));
        }
        let content = json!({"v":1,"kind":kind,"title":kind,"fields":fields});
        db.put(&format!("{kind}.nqv"), kind, &content.to_string()).unwrap();
    }
    let list = serde_json::to_string(&items(&db)).unwrap();
    assert!(!list.contains("HIDDEN-"), "no secret in the list or its search words");
    for (kind, secrets, _) in cases {
        let id = id_of(&db, kind);
        assert_eq!(items(&db).into_iter().find(|i| i.id == id).unwrap().subtitle, format!("shown-{kind}"));
        let d = detail(&db, &id).unwrap();
        assert!(!serde_json::to_string(&d).unwrap().contains("HIDDEN-"), "{kind}");
        assert_eq!(d.fields.iter().filter(|f| f.secret).map(|f| f.key.as_str()).collect::<Vec<_>>(), secrets, "{kind}");
        let first = value_of(&db, &id, secrets[0]).map(|v| v.to_string());
        assert_eq!(first, Some(format!("HIDDEN-{kind}-{}", secrets[0])));
    }
}

#[test]
fn a_certificate_entry_shows_what_the_pc_read_and_keeps_its_passwords_hidden() {
    let details = json!([{"id":"f1","name":"app","format":"pkcs12","hasPrivateKey":true,"certs":[
        {"subject":"CN=Demo App","sha1":"AA:BB","sha256":"CC:DD","notAfterMs":1_939_248_000_000_i64},
        {"subject":"CN=Demo CA","sha1":"EE:FF","sha256":"11:22","notAfterMs":-5}]}]);
    let hidden = ["FIRST-HIDDEN-1", "SECOND-HIDDEN-2"];
    let content = json!({"v":1,"kind":"cert","title":"Signing","fields":{"password":hidden[0],"keyPassword":hidden[1],"alias":"upload",
        "usedFor":"signing","certDetails":details.to_string()}});
    let mut db = Db::new();
    db.device = "a".repeat(32);
    db.put("Signing.nqv", "cert", &content.to_string()).unwrap();
    let item = items(&db).remove(0);
    assert_eq!((item.kind.as_str(), item.subtitle.as_str()), ("cert", "signing"));
    let d = detail(&db, &item.id).unwrap();
    let all = serde_json::to_string(&d).unwrap();
    assert!(hidden.iter().all(|h| !all.contains(h)) && !all.contains("hasPrivateKey"), "no password, and never the stored JSON as it is");
    let shown: Vec<(&str, &str)> = d.fields.iter().filter(|f| !f.secret).map(|f| (f.label.as_str(), f.value.as_deref().unwrap_or(""))).collect();
    for want in [("Issued to", "CN=Demo App"), ("SHA-1", "AA:BB"), ("Valid until", "2031-06-15"), ("Issued to (2)", "CN=Demo CA")] {
        assert!(shown.contains(&want), "{want:?} in {shown:?}");
    }
    assert!(!shown.iter().any(|(label, _)| *label == "Valid until (2)"), "a time that makes no sense is left out");
    assert_eq!(value_of(&db, &item.id, "password").as_deref().map(String::as_str), Some(hidden[0]));
}

#[test]
fn the_list_names_things_without_a_single_secret_or_note_text() {
    let db = vault();
    let list = items(&db);
    let titles: Vec<&str> = list.iter().map(|i| i.title.as_str()).collect();
    assert_eq!(titles, ["api", "broken", "Card", "Diary", "Mail", "Server"], "no folders, nothing deleted or in the bin");
    let all = serde_json::to_string(&list).unwrap();
    for hidden in HIDDEN.iter().chain(["dear diary", "work mail", "GEZDGNBVGY3TQOJQ", "PASSKEY-PRIVATE"].iter()) {
        assert!(!all.contains(hidden) && !all.to_lowercase().contains(&hidden.to_lowercase()), "{hidden} is in the list");
    }
    let mail = list.iter().find(|i| i.title == "Mail").unwrap();
    assert_eq!((mail.subtitle.as_str(), mail.folder.as_str(), mail.has_totp), ("me@example.com", "Work", true));
    for found in ["mail.example.com", "accounts.example.org", "work", "me@"] {
        assert!(mail.search.contains(found), "{found}");
    }
    assert_eq!(mail.site, "mail.example.com", "the main website's host, without the path");
    assert!(list.iter().filter(|i| i.kind != "login").all(|i| i.site.is_empty()), "only logins belong to a website");
    assert_eq!(list.iter().find(|i| i.title == "Card").unwrap().subtitle, "ending 9876");
    assert_eq!(list.iter().find(|i| i.title == "Server").unwrap().subtitle, "root@box.example.net");
}

#[test]
fn a_detail_holds_secret_fields_without_their_values() {
    let db = vault();
    for item in items(&db) {
        let d = detail(&db, &item.id).unwrap();
        let all = serde_json::to_string(&d).unwrap();
        for hidden in HIDDEN {
            assert!(!all.contains(hidden), "{hidden} is in the detail of {}", item.title);
        }
        assert!(!all.contains("PASSKEY-PRIVATE") && !all.contains("GEZDGNBVGY3TQOJQ"), "{}", item.title);
        assert!(d.fields.iter().all(|f| f.secret == f.value.is_none()), "{}", item.title);
    }
    let mail = detail(&db, &id_of(&db, "Mail")).unwrap();
    let labels: Vec<&str> = mail.fields.iter().map(|f| f.label.as_str()).collect();
    assert_eq!(labels, ["Username", "Password", "Website", "Other website", "Recovery email", "Answer", "Backup code 1 (used)", "Notes"]);
    assert!(mail.has_totp);
    assert!(mail.notice.unwrap().contains("passkey"));
    let keys: Vec<(&str, &str, &str)> = mail.passkeys.iter().map(|p| (p.site.as_str(), p.user.as_str(), p.created.as_str())).collect();
    assert_eq!(keys, [("mail.example.com", "me@example.com", "2023-11-14")], "one that names no website is left out");
    let shown = serde_json::to_string(&detail(&db, &id_of(&db, "Mail")).unwrap()).unwrap();
    for never in ["PASSKEY-PRIVATE", "CRED-ID-1", "HANDLE-1"] {
        assert!(!shown.contains(never), "{never}");
    }
    let flags: Vec<&str> = items(&db).iter().filter(|i| i.has_passkey).map(|i| i.title.as_str()).map(|t| if t == "Mail" { "Mail" } else { "other" }).collect();
    assert_eq!(flags, ["Mail"]);
    let diary = detail(&db, &id_of(&db, "Diary")).unwrap();
    assert_eq!(diary.fields[0].value.as_deref(), Some("dear diary"), "a note is what was opened");
}

#[test]
fn a_value_comes_out_only_by_its_own_name() {
    let db = vault();
    let get = |title: &str, key: &str| value_of(&db, &id_of(&db, title), key).map(|v| v.to_string());
    assert_eq!(get("Mail", "password").as_deref(), Some(HIDDEN[0]));
    assert_eq!(get("Mail", "custom-1").as_deref(), Some(HIDDEN[2]));
    assert_eq!(get("Mail", "code-0").as_deref(), Some(HIDDEN[3]));
    assert_eq!(get("Card", "number").as_deref(), Some(HIDDEN[4]));
    assert_eq!(get("Server", "keyfile-0").as_deref(), Some(HIDDEN[7]));
    for key in ["totp", "passkeys", "keyFiles", "auth", "nope", ""] {
        assert_eq!(get("Mail", key), None, "{key}");
        assert_eq!(get("Server", key), None, "{key}");
    }
}

#[test]
fn an_entry_that_cant_be_read_shows_nothing_of_its_raw_text() {
    let db = vault();
    let d = detail(&db, &id_of(&db, "broken")).unwrap();
    assert!(d.fields.is_empty());
    assert!(d.notice.unwrap().contains("couldn't be read"));
}

#[test]
fn deleted_and_binned_entries_cant_be_asked_for_by_id() {
    let db = vault();
    for e in db.entries.values().filter(|e| !e.is_live()) {
        assert!(detail(&db, &e.id).is_none());
        assert!(value_of(&db, &e.id, "text").is_none());
    }
    assert!(db.entries.values().filter(|e| !e.is_live()).count() >= 2);
    assert!(detail(&db, "not-an-id").is_none());
}

#[test]
fn the_2_step_code_is_the_standard_one() {
    // RFC 6238's SHA-1 key, at 59 s: the same vector the desktop is tested with.
    let content = json!({"totp":"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"}).to_string();
    let now = notiq_core::vault_totp::totp_now("login", &content, 59_000).unwrap();
    assert_eq!((now.code.as_str(), now.remaining), ("287082", 1));
    assert!(now_ms() > 0);
}

#[test]
fn a_kind_the_phone_doesnt_know_is_never_shown_as_a_note() {
    let mut db = Db::new();
    db.device = "a".repeat(32);
    for (path, ext, content) in [
        ("bank.nqv", "bank", json!({"v":1,"kind":"bank","title":"B","fields":{"pin":"PIN-SECRET-1"}}).to_string()),
        ("other.nqv", "newthing", json!({"fields":{"token":"PIN-SECRET-1"}}).to_string()),
    ] {
        db.put(path, ext, &content).unwrap();
    }
    for item in items(&db) {
        let d = detail(&db, &item.id).unwrap();
        assert!(d.fields.is_empty(), "{}", item.title);
        assert!(d.notice.unwrap().contains("newer than the phone app"));
        assert!(value_of(&db, &item.id, "text").is_none());
    }
    // A note that merely is JSON stays a note.
    db.put("config.nqv", "json", r#"{"theme":"dark"}"#).unwrap();
    let id = id_of(&db, "config");
    assert!(value_of(&db, &id, "text").is_some());
}
