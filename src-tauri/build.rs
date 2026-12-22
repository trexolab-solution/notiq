fn main() {
    // Google Drive sign-in needs the Desktop client secret at compile time (never committed).
    println!("cargo:rerun-if-env-changed=NOTIQ_GOOGLE_CLIENT_SECRET");
    // Checksums of the server helper this release ships (src/ssh_terminal/sudo.rs).
    println!("cargo:rerun-if-env-changed=NOTIQ_HELPER_SHA256_X86_64");
    println!("cargo:rerun-if-env-changed=NOTIQ_HELPER_SHA256_AARCH64");
    tauri_build::build()
}
