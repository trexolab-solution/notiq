use super::*;

fn temporary(label: &str) -> (Candidate, File) {
    let path = std::env::temp_dir().join(format!("notiq-{}-{label}", std::process::id()));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .unwrap();
    (Candidate(path), file)
}

#[test]
fn copies_binary_attributes_and_detects_concurrent_edits() {
    let (_original, mut source) = temporary("original");
    let (_replacement, target) = temporary("target");
    let mut attrs = attributes(&source).unwrap();
    attrs.insert(CString::new("user.notiq").unwrap(), vec![0, 255, 1]);
    preserve(&source, &source.metadata().unwrap(), &attrs).unwrap();
    let before = source.metadata().unwrap();
    preserve(&target, &before, &attributes(&source).unwrap()).unwrap();
    assert_eq!(attributes(&target).unwrap(), attrs);
    source.write_all(b"changed").unwrap();
    assert_eq!(
        unchanged(&before, &source.metadata().unwrap()),
        Err("changed")
    );
}

#[test]
fn refuses_invalid_sshd_config_or_missing_validator() {
    let (path, mut file) = temporary("config");
    file.write_all(b"InvalidNotiqDirective yes\n").unwrap();
    assert_eq!(validate(&path.0), Err("validation"));
}
