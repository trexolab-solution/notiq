# Mobile checks

From the repository root with the desktop development dependencies installed, run

    node --test mobile/app/tests/mobile.test.mjs
    cargo test --locked --manifest-path mobile/core/Cargo.toml
    cargo check --locked --manifest-path mobile/app/src-tauri/Cargo.toml

The WebView tests use happy-dom and a mock Tauri bridge. The 5,000-entry test measures a burst of searches including debounce. It also checks that only the final query renders. The time is machine-dependent.

With the Android SDK and NDK configured, run from mobile/app/src-tauri/gen/android

    .\gradlew.bat :app:testUniversalDebugUnitTest

From mobile/app, build the ARM64 test APK using

    node ../../node_modules/@tauri-apps/cli/tauri.js android build --debug --apk --target aarch64 --ignore-version-mismatches

The project uses Tauri's injected global API on mobile. The CLI flag follows the existing mobile build script. Check the reported package versions when upgrading Tauri.

## Device integration checks

Use only a disposable test vault and test account on a test device. Debug builds permit screenshots.

1. Unlock, reveal a sample value, leave the app, then return. Check the lock screen. Disable background locking, repeat and check that the field is masked. Re-enable background locking.
2. Set a 15-second clipboard timeout. Copy a demo password, replace it with harmless text in another app and return after 15 seconds. The replacement should remain. Repeat without replacing it. The owned copy should clear when the app regains clipboard access.
3. Enable fingerprint unlock and secret verification. Cancel a prompt for a hidden field. No value should appear or copy. Verify the same behavior after tapping a favourite's copy button. Turn off verification with the master password.
4. Choose Notiq as Android's autofill service. In Settings, tap Test autofill, select Notiq demo and tap Check autofill. The form uses synthetic credentials. Check an actual browser separately with a test account.
5. Add Notiq in Android's Quick Settings editor. Launch it from the tile and check lock behavior. Try offline unlock, pull to sync and reconnect.
6. Check Hindi and English with large text, dark and light themes, a narrow phone, TalkBack and the keyboard open. Review the bottom actions and all autofill screens before release.
