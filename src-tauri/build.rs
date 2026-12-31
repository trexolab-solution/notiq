fn main() {
    if !matches!(
        std::env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("android" | "ios")
    ) {
        build_file_save();
    }
    // Google Drive sign-in needs the Desktop client secret at compile time (never committed).
    println!("cargo:rerun-if-env-changed=NOTIQ_GOOGLE_CLIENT_SECRET");
    // Checksums of the server helper this release ships (src/ssh_terminal/sudo.rs).
    println!("cargo:rerun-if-env-changed=NOTIQ_HELPER_SHA256_X86_64");
    println!("cargo:rerun-if-env-changed=NOTIQ_HELPER_SHA256_AARCH64");
    tauri_build::build()
}

// Build from audited source, never fetch or execute a pre-built remote helper.
// A separate target directory avoids locking the outer Cargo build.
fn build_file_save() {
    println!("cargo:rerun-if-changed=sftp-save/Cargo.toml");
    println!("cargo:rerun-if-changed=sftp-save/Cargo.lock");
    println!("cargo:rerun-if-changed=sftp-save/src");
    let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("file-save");
    let status = std::process::Command::new(std::env::var_os("CARGO").unwrap())
        .args([
            "build",
            "--locked",
            "--release",
            "--manifest-path",
            "sftp-save/Cargo.toml",
        ])
        .args([
            "--target",
            "x86_64-unknown-linux-musl",
            "--target",
            "aarch64-unknown-linux-musl",
        ])
        .arg("--target-dir")
        .arg(output)
        .env_remove("CARGO_ENCODED_RUSTFLAGS")
        .env("RUSTFLAGS", "-C linker=rust-lld")
        .status()
        .expect("Could not build the file save helper");
    assert!(status.success(), "Install the Rust targets with rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl");
}
