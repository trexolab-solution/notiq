# Notiq Vault mobile app: plan (version 1)

Tareekh: 29 November 2026. Status: **Step 0 pass. App ka code abhi nahi likha gaya.**

## 0. Step 0 ke nateeje (29 November 2026)

Phone: POCO X6 Pro 5G, Android 16, arm64. Test app sirf debug build thi.

| Test | Nateeja |
|---|---|
| 0a: Tauri app phone par | Chali. USB install ke liye "Install via USB" chalu karna pada. |
| 0b: asli `vault_core.rs` phone par | Chala. Unlock 165 se 176 ms; vault banana 168 se 246 ms; galat password refuse; sealed note wapas mila. |
| 0c: Android se desktop ki `appDataFolder` files | **Dikhin:** `vault.meta`, 1 device snapshot, 1 history file. Same account, same Cloud project ka Android client, `AuthorizationClient`, `drive.appdata`. |
| Dobara token | Doosri baar bina screen par poochhe mila (kuch hi minute ke andar). Lambe time baad abhi check nahi hua. |

Matlab: **Plan B ki zarurat nahi.** Test mein sirf file list padhi gayi; file ka data download ya decrypt abhi nahi hua.

Build ke liye yaad rakhne wali baatein: Tauri CLI `node <repo>/node_modules/@tauri-apps/cli/tauri.js` se chalana, aur banne wali `BuildTask.kt` mein bhi yahi raasta. Android Platform 37.0 build ne khud lagaya. Native button web view banne ke baad hi jodna (pehle joda to dhak gaya).

## 1. Tay ho chuka

- Sirf dekhna aur copy. Add, edit, delete nahi.
- Sirf mere apne istemal ke liye. APK seedha install hogi, Play Store nahi.
- Platform Android maana hai (APK ki baat thi).

## 2. Version 1 mein kya hai aur kya nahi

| Hai | Nahi hai |
|---|---|
| Vault Drive se laana (ya backup file se, section 4) | Add, edit, delete |
| Master password aur fingerprint se unlock | Autofill, passkeys |
| Search, list, entry details | Attachments |
| Fields copy, OTP code | Notes editor, terminal, file manager, AI |
| Offline kholna, manual refresh | In-app updater, iPhone |

## 3. Banane ka tareeka

- **App:** Tauri v2 mobile, alag folder `mobile/` mein. UI chhoti aur phone ke liye nayi.
- **Core:** vault ka encryption, database, merge aur sync padhne wala Rust code ek shared crate mein.
  - Code padhne par: `vault_core`, `vault_db`, `vault_merge`, `vault_hlc`, `sync/seal`, `sync/engine` mein Tauri ka seedha istemal nahi hai. Par ye kuch doosre modules se jude hain, isliye alag karne mein kaam lagega. **Android build abhi try nahi hui.**
  - `sync/gdrive` desktop ka sign-in (loopback) aur desktop keychain istemal karta hai. Android ke liye token dene wala hissa alag karna hoga.
  - Core alag karte waqt desktop ka behaviour nahi badalna hai. Har kadam par desktop ke saare tests pass hone chahiye.
- **Android ka native hissa (Kotlin):** Google authorization, fingerprint + Keystore, screenshot block, clipboard.
- **Data padhna:** engine mein `download_vault` pehle se saare device snapshots padhkar ek database banata hai. Isi ko istemal karenge.

## 4. Google Drive: sabse bada khula sawaal

Google docs (29 November 2026 ko padhe):

- `appDataFolder` ko "sirf wahi app" padh sakti hai jisne data banaya. **Ye saaf nahi likha ki usi Cloud project ka doosra (Android) client padh sakta hai ya nahi.** Isliye pehle test.
- Android OAuth client ke liye custom URI scheme band hai aur loopback deprecated hai. Google `AuthorizationClient` (Play Services) recommend karta hai. Isme app ka package name aur signing key ka SHA-1 dena hota hai.
- Is raaste mein phone par thodi der (lagbhag 1 ghanta) wala access token milta hai. Google kehta hai refresh token device par na rakhein. Dobara token bina sawaal ke mil jata hai ya nahi, ye test karna hai.
- OAuth consent screen "Testing" status mein ho to refresh token 7 din mein expire hota hai. Google Cloud console mein status check karna hai.

**Agar test fail ho (Plan B):** Google ke bina, desktop se encrypted vault backup (`.nqb`) phone par bhejkar app mein import karna. Ye pakka simple hai, par har badlav ke baad nayi file bhejni padegi.

Docs: [appDataFolder](https://developers.google.com/workspace/drive/api/guides/appdata), [native app OAuth](https://developers.google.com/identity/protocols/oauth2/native-app), [Android authorization](https://developer.android.com/identity/authorization), [OAuth overview](https://developers.google.com/identity/protocols/oauth2), [developer verification](https://developer.android.com/developer-verification).

## 5. Security sawaal

| Sawaal | Jawab |
|---|---|
| Kaun istemal karega? | Sirf owner, apne phone par. App ka koi server ya account nahi. |
| Kaunsa data padhta/likhta hai? | Poora vault padhta hai. Drive par kuch nahi likhta. Phone par sirf encrypted vault copy aur settings. |
| ID badalkar doosre ka data? | n/a (server nahi). Drive access sirf apne Google account ka. |
| User kya set kar sakta hai? | Sirf app settings (auto-lock time, clipboard time). Vault data nahi. |
| Kya input aata hai? | Master password; Drive se aaye ya import kiye encrypted files. Files bharose ke layak nahi maani jayengi. |
| 10,000 baar kya dohraya ja sakta hai? | Password andaza lagana. App mein delay rahega. Chori hui file par app ka delay kaam nahi karta; wahan bachav sirf mazboot master password aur Argon2 hai. |
| Paisa, email, SMS, paid API? | Nahi. Drive API ki normal limit. |
| Files, URL, HTML, AI? | Encrypted files aur vault ka text. Text ko HTML ki tarah render nahi karenge. URL sirf tap karne par browser mein khulega, sirf `http`/`https`. AI nahi. |
| Logs mein kya? | Sirf error codes. Password, token, entry ka naam, host kabhi nahi. |
| Beech mein fail ho to? | Nayi copy poori verify hone ke baad hi purani ki jagah le (atomic). Fail hone par purani copy chalti rahe. |

## 6. Controls

| Khatra | Control |
|---|---|
| Bug se Drive ka vault bigadna | Drive provider par read-only parda: `put` aur `delete` code mein hi mana, request banne se pehle error. `drive.appdata` permission likhne bhi deti hai, isliye rok app ke code mein hai. |
| Chori ya badli hui file | Maujooda authenticated decryption; vault ID aur snapshot generation check; purani generation chupchaap nayi ki jagah na le. Size limit, kharab file par saaf error. |
| Phone kho jana | Phone par vault hamesha encrypted. Master password kahin save nahi. |
| Fingerprint unlock | Vault key ko Android Keystore ki key se wrap karna jo sirf strong biometric ke baad chale. Naya fingerprint jude to wo key bekaar ho, aur master password maange. Master password hamesha raasta rahe. |
| Khula chhoda phone | Auto-lock (default 1 minute). App background mein jaye to turant ya chune hue time par lock. Lock par memory se key aur data hatana. |
| Screenshot, recent apps | `FLAG_SECURE`. |
| Clipboard | "Sensitive" mark karna aur 30 second baad saaf karne ki koshish. Background mein Android ye hone deta hai ya nahi, test karna hai. |
| Backup se data bahar jana | Android auto-backup aur device transfer se app data bahar. |
| WebView | Sirf app ke andar ka UI; bahar ki koi website load nahi; sakht CSP; release mein WebView debugging aur devtools band. |
| Network | Sirf Google ke zaroori addresses. Koi analytics nahi. |
| Google token | Memory mein; log nahi; web UI ko kabhi nahi diya jayega. |
| APK signing key | Repo ke bahar, do surakshit jagah backup. Kabhi commit nahi. |

Server na hone se "doosra user refuse ho" aur "anonymous caller refuse ho" wale test yahan lagu nahi hote. Unki jagah: **locked app kuch na de**, aur **likhne ki har koshish refuse ho**.

## 7. Tests

1. Locked haalat mein har data command `VAULT_LOCKED` de.
2. Read-only provider: `put` aur `delete` fail hon, aur poore sync flow mein network par ek bhi likhne wali request na jaye (mock server par ginti).
3. Galat master password refuse ho; baar-baar galti par delay lage, app band karke kholne par bhi.
4. Badli, kati, doosre vault ki ya purani generation wali file refuse ho, aur pehle wali copy bachi rahe.
5. Desktop se bana vault phone par bilkul wahi entries dikhaye (fixtures se), delete hui entries na dikhein.
6. OTP code desktop ke code se mile.
7. Biometric badalne ke baad fingerprint unlock band ho.
8. Release APK: debuggable nahi, WebView debugging band, backup se data bahar, screenshot band.
9. Logs mein test password ya token na mile.
10. Core crate alag karne ke baad desktop ke saare tests pass hon.

## 8. Phases

| Step | Kaam | Aage kab badhein |
|---|---|---|
| 0a | Android tools lagana; khaali Tauri app phone par chalana | App phone par khule |
| 0b | Chhota Rust test: Argon2 aur vault kholna Android par | Phone par unlock ho aur time theek lage |
| 0c | Drive test: Android sign-in se `appDataFolder` list karna | Desktop ki `vault.meta` dikhe. Warna Plan B |
| 1 | Core crate alag karna, read-only provider | Desktop ke tests pass |
| 2 | Vault laana, master password unlock, offline copy | Tests 1 se 5 |
| 3 | Search, list, details, copy, OTP | Test 6 |
| 4 | Fingerprint, auto-lock, screenshot, clipboard | Tests 7 se 9 |
| 5 | Security review, phone par asli check, signed APK | Critical/High khatam |

Step 0 fail hua to aage badhne se pehle plan dobara dekhenge.

## 8b. Step 1 ho gaya (29 November 2026)

- `mobile/core` desktop ki hi files compile karta hai (`vault_core`, `vault_db`, `vault_merge`, `vault_hlc`, `sync/seal`, `sync/provider`, `sync/reader`). Desktop mein sirf `atomic_write` aur `SharePolicy` apni files mein gaye.
- Likhne ki rok plan se zyada sakht hai: reader sirf `ReadStore` (`list`, `get`) jaanta hai, `put`/`delete` hai hi nahi; Drive client sirf `GET` banata hai.
- Reader tests desktop ke test suite mein hain (`cd src-tauri && cargo test --lib`), taaki asli sync engine ke banaye data par chalein. Drive client tests `cd mobile/core && cargo test`.

**Aage ke steps ke liye zaroori (security review se):**

1. Offline copy aur `Seen` (vault id, generations, hashes, `seen_ms`) ek saath atomic likhna; app-private, Android backup/restore se bahar. Error par dono waise hi rahein. Copy hote hue `Seen::default()` kabhi nahi.
2. Ek samay mein ek hi refresh.
3. `forget_devices` sirf user ki saaf haan par, usi `DeviceGone` ke IDs ke saath; ghati hui `Seen` akeli save nahi, sirf safal read ke saath. Confirm screen bataye ki data badal sakta hai.
4. `Older` par phone atak sakta hai (rare): "dobara se download" sirf authentication aur khatre ki chetavani ke saath, kabhi apne aap nahi.
5. Offline kholte waqt aur app khuli rehne par bhi expiry sweep; `seen_ms` lagana aur save karna.
6. Unlock throttle, online refresh par bhi.
7. Kotlin: sirf `drive.appdata`; apni koi Drive request nahi; token na log, na save. JNI se koi doosra HTTP raasta nahi; errors/panics mein secret nahi.
8. UI: entries ID se pehchaanna (do entries ka path same ho sakta hai); paths aur attachment naam bharose ke layak nahi; "last refreshed" dikhana.
9. 403 `Auth` ya rate limit se local data kabhi na mite.

**Maani hui seema:** purani copy ki umar PCs ki apni ghadi se napi jati hai. Bahut pehle kiya gaya par der se upload hua delete, umar ke hisaab se pakad mein aane se pehle bhulaya ja sakta hai. Pakka ilaj: desktop deletion records tab tak rakhe jab tak koi purani copy maujood ho.

## 8c. Step 2: phone par pehla download (29 November 2026)

- Debug build, test vault: Google Drive se download aur master password se kholna **chal gaya** (screen par 3 entries). Offline unlock, refresh, galat password aur ginti ka desktop se milaan abhi phone par check nahi hue.
- Pehli koshish `[8] UNREGISTERED_ON_API_CONSOLE` par ruki: har package name ka apna Android OAuth client chahiye. Naya client banane ke baad chala. Ye wajah sirf phone ke log mein Google ki line se mili; app ab sign-in fail hone par Google ka numeric code dikhati hai.
- Signed release build ka signing key alag hoga, isliye uska bhi apna Android client banana hoga.
- Debug build mein screenshot allow hain; release mein block rehta hai.

## 8d. Step 3: screens (29 November 2026)

- List, search, type filter, detail, Show/Hide, copy aur 2-step code bane. `mobile/core/src/view.rs` list aur detail mein secret value nahi deta; value sirf naam se maangne par.
- Copy Rust se Android clipboard mein jati hai (sensitive mark, lagbhag 30 s baad saaf; app band ho gayi ho to agli baar khulne par).
- 2-step code desktop ka hi code hai (`vault_totp.rs`).
- Screen flow ke tests desktop ke vitest suite mein: `src/lib/mobileScreens.test.ts`.
- Phone par copy, clipboard saaf hona, Back button aur OTP abhi check nahi hue.
- Auto-lock, fingerprint aur signed release build Step 4 aur 5 mein.

## 8e. Step 4: settings, auto-lock, fingerprint, UI (29 November 2026)

- Settings: bina touch ke lock (30 s, 1, 5, 15 min), app chhodne par lock (default chalu), clipboard time (15, 30, 60 s), theme. Sirf unlocked app badal sakti hai; kharab file par sakht defaults.
- Auto-lock Rust mein, wall aur steady dono ghadiyon se. App chhodne ki khabar `DevicePlugin.onStop` se, aur page se bhi (`vault_left`). Chhodna us download ya fingerprint unlock ko bhi radd karta hai jo raaste mein ho.
- Fingerprint: Android Keystore ki biometric-bound key vault key ko seal karti hai. Chalu karne ke liye master password; naya master password (phone ke refresh ke baad), copy hatana, ya biometric setup badalna ise band karta hai.
- Background wala lock clipboard saaf nahi karta (copy karke doosri app mein paste karna hota hai); haath se Lock saaf karta hai.
- Screenshot ki setting jaan-boojhkar nahi jodi; release mein block hai. Rakhna hai ya nahi, ye tay karna baaki.
- **Phone par check baaki:** lock-on-leave har screen se; Google screen se Home phir icon ya recents; fingerprint chalu karna aur kholna, prompt ke beech Home; nayi ungli jodne par band hona; PC par password badalna; font size badalne ke baad fingerprint aur refresh; logcat mein koi key ya value nahi.

## 8f. UI polish aur Google Drive screen (29 November 2026)

- App ka naam ab sirf **Notiq**. Package id wahi hai (`com.trexolab.notiq.vault`), isliye Google sign-in client badalna nahi pada.
- Launcher icon: pehle Tauri ka template icon tha. Ab Notiq logo ka adaptive icon (108 dp layer mein 59 dp logo, background `#21232A`).
- Nayi **Google Drive** screen (list ki strip aur Settings se): account, poore Google account ki jagah (exact free), Notiq ki hidden files ka size, sync karne wale PCs aur unka aakhri upload.
- Yeh jaankari sirf refresh ke waqt GET se aati hai, sealed copy ke andar rehti hai, aur lock par page se hat jaati hai. Google na bataye to woh hissa dikhta nahi; refresh fail nahi hota.
- Icons: Lucide (desktop wali `lucide-react` se). `node mobile/app/make-icons.mjs` sirf 21 icons `web/icons.js` mein likhta hai (4 KB), licence `web/icons.LICENSE.txt`.
- Animations: refresh icon ghumta hai, button ke andar spinner, copy par tick, 2-step countdown bar, screen badalne ki halki movement, galat password par hilna. Phone mein animation band ho to sirf halka fade.
- Phone par jaanchna baaki: asli account par email/storage aata hai ya nahi (`drive.appdata` permission se), aur icon launcher mein kaisa dikhta hai.

## 8g. Step 5: signed release build (29 November 2026)

- Release APK bana (lagbhag 12 MB, arm64). Jaanch: debuggable nahi, backup aur cleartext band, permissions sirf internet aur biometric, R8 ke baad chaaron plugins ke commands maujood.
- "Test build" wali line sirf debug build mein dikhti hai.
- Signing: `mobile/app/sign-release.ps1` user khud chalata hai. Key repo ke bahar user folder mein; password sirf keytool/apksigner poochte hain. Key aur password ka backup user ke paas.
- Is key ke SHA-1 ka apna Android OAuth client chahiye. Debug app hata kar hi release install hogi (signature alag).
- Poore app ka release review: koi finding nahi.
- **Asli vault se pehle, signed release par test vault se:** screenshot aur recents preview band; app chhodne par lock (Google screen aur fingerprint prompt ke beech Home bhi); nayi ungli jodne par fingerprint unlock band; clipboard saaf; sign-in, unlock, reveal, copy, refresh ke dauran logcat mein password, token, key ya value nahi.
- **Phone par (29 November):** signed release install hui; debuggable nahi, web view debug socket nahi, secure window, crash nahi. Naye client se test vault download hokar khuli. Phone ke log mein app ki lines mein token, bearer header, password ke shabd, Drive file naam nahi mile. User ne pushti ki: screenshot band, lock, fingerprint aur clipboard ki jaanch sahi. Step 5 poora.
- **Seema:** app mein Google account badalne ka button nahi hai.

## 9. Is PC ki haalat (29 November 2026)

- Android Studio aur Android SDK nahi mile; `ANDROID_HOME` aur `NDK_HOME` set nahi.
- Java 17 installed hai, par `JAVA_HOME` JDK 8 par hai.
- Rust 1.95.0 hai, par sirf Windows target. Android targets jodne honge.
- Chahiye: Android Studio (SDK, platform-tools, NDK), Rust Android targets, `JAVA_HOME` JDK 17 par, phone par USB debugging.

## 10. Jaankari ke liye aur khatre

- **Disconnect wali dikkat** (desktop revoke karta hai) phone judne se pehle tay karni hai. Phone ke "sign out" mein bhi revoke nahi karna chahiye.
- Phone kuch upload nahi karta, isliye desktop ki Devices list mein nahi dikhega.
- Master password badalne se phone ki purani offline copy par naya password lagu nahi hota.
- Google ka developer verification: docs ke mutabik 30 September 2026 se Brazil, Indonesia, Singapore aur Thailand mein, aur 2027 mein duniya bhar mein. India ki tareekh us page par nahi hai. Apne phone par apni APK lagane ka niyam us page par saaf nahi hai; release se pehle dobara check karna hai.

## 11. Mujhse chahiye

1. Phone ka Android version.
2. Google Cloud console mein OAuth consent screen ka publishing status.
3. Android tools lagane ki ijazat (bade downloads hain).
