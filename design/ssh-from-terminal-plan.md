# Plan: Vault ke SSH entry ko apne terminal aur VS Code se chalana

Status: **ban gaya hai (2026-12-05), commit/release nahi hua**. Sirf Windows. Plan se jo badla wo section 11 me hai.

## 1. User ke liye

```
ssh prod-server
```

PowerShell, `scp`, `sftp`, `git` aur VS Code Remote-SSH, sab `~/.ssh/config` ke is block se chalenge:

```
Host prod-server
    User ubuntu
    ProxyCommand "C:\path\to\notiq.exe" ssh-proxy prod-server
    HostKeyAlias notiq-local
    UserKnownHostsFile "C:\path\to\notiq-known-hosts"
    StrictHostKeyChecking yes
    PubkeyAuthentication no
    PasswordAuthentication no
    KbdInteractiveAuthentication no
```

Block Notiq banayega. Card me usi jagah do button: **Add to SSH config** aur **Copy**. Notiq SSH config ko sirf button dabane par badlega.

### Add to SSH config kaise likhega

- Notiq apne blocks alag file `~/.ssh/notiq_config` me rakhega. User ki `~/.ssh/config` me sirf ek line judegi, sabse upar: `Include notiq_config`. (Upar isliye ki pehli milne wali setting jeet-ti hai.)
- Pehli baar badalne se pehle backup: `config.notiq-backup`.
- `.ssh` folder ya `config` na ho to ban jayega.
- Usi naam ka `Host` user ki config me pehle se ho to **kuch nahi likhega**, naam badalne ko kahega.
- File read-only, link, ya anjaan encoding wali ho to haath nahi lagayega; sirf Copy ka raasta batayega.
- Likhna atomic hoga (aadhi file kabhi nahi).
- Judne ke baad button **Added** dikhayega, saath me **Remove**. Aakhri block hatne par `Include` line bhi hat jayegi.
- Turn off karne par block hat jayega.
- Entry ka username badle to card **Update** dikhayega.
- Config me jaane wali har value jaanchi jayegi: alias sirf `[a-z0-9_-]` (dot nahi); username me space, quote ya naya line ho to mana. Warna bahar se aayi entry config me apni setting ghusa sakti hai.

## 2. Andar kaise chalega

```
ssh.exe  <-stdin/stdout->  notiq.exe ssh-proxy  <-127.0.0.1 + token->  Notiq app  <-SSH->  server
                           (sirf pipe, koi secret nahi)                (key/password yahin)
```

- `notiq.exe ssh-proxy <naam>` bina window ke chalta hai (browser wale native host jaisa). Wo sirf bytes aage badhata hai.
- Notiq app `ssh.exe` ke liye SSH server banta hai, aur asli server ke liye SSH client.
- Sign-in, jump host aur host key jaanch ke liye maujooda `ssh_client` wala code istemal hoga.
- Browser extension wale channel se **alag** listener aur alag token. Feature band ho to listener hi nahi chalta.

## 3. Screens

**SSH entry, Connection panel, card ke neeche: "Use from your own terminal"**

- Band ho: ek line ki jaankari aur **Turn on** button.
- Chalu ho: terminal naam (alias), phir teen kadam:
  1. Config block, uske saath **Add to SSH config** aur **Copy**.
  2. Terminal me `ssh <naam>` chalao.
  3. VS Code me *Remote-SSH: Connect to Host* aur `<naam>` chuno.
- Neeche "Kaam nahi kar raha?": Notiq band hai, Git apna ssh use kar raha hai, host key badal gayi, passphrase save nahi hai.
- Aakhri connection ka samay aur **Turn off**.

**Settings:** poore feature ka switch (default off) aur "sab terminal access band karo".

**Approval window:** entry ka naam, `user@server`, **Allow** / **Deny**, "10 minute tak dobara mat pooch" (default off). Server pehli baar ho to uski fingerprint bhi dikhegi. Vault locked ho to pehle master password.

## 4. Security sawal

| Sawal | Jawab |
|---|---|
| Kaun istemal karega | Sirf vault ka maalik, isi PC par, unlock aur approval ke baad |
| Kya padhta, likhta hai | Chuni hui SSH entry padhta hai. Likhta hai: alias list, local host key, trusted server keys |
| ID badal kar kya mil sakta hai | Doosra alias maangne par bhi approval chahiye. Anjaan ya band alias par ek jaisa jawab, koi list nahi |
| User kya set kar sakta hai / nahi | Set: on/off, alias. Nahi: ssh ki taraf se host, user ya key badalna. Ye sirf entry se aate hain |
| Input aur seema | Alias `[a-z0-9._-]`, 1-63 akshar. Hello message 1 KB tak. Kisi aur protocol par connection band |
| 10,000 baar dohraya to | Popup ki baarish. Seema: ek samay me ek approval, 8 connection, 3 Deny ke baad 60 second ka rok |
| Paisa, email, paid API | n/a |
| File, URL, HTML, AI | n/a (data sirf aage jata hai, Notiq use padhta ya dikhata nahi) |
| Log me kya | Samay, alias, allow/deny. Command, data, password, key kabhi nahi |
| Beech me fail ho to | Connection band, ssh ko saaf error. Aadhi haalat me koi secret file nahi bachti |

## 5. Niyam (controls)

1. **Approval hi asli taala hai.** Isi Windows user ka koi bhi program token padh sakta hai, isliye token par bharosa nahi.
2. Approval window me maangne wale program ka naam "pakka" bata kar nahi dikhega, kyunki wo jhootha bataya ja sakta hai.
3. Per-entry on/off aur alias **sirf is device par** rahenge. Sync ya import se aayi entry apne aap chalu nahi hogi. Entry ki stable ID se judega.
4. Asli server ki host key: pinned fingerprint ya trusted list se match ho. Badli ho to mana. Nayi ho to user se poocha jayega.
5. `-L` aur `-D` chalenge (VS Code ko chahiye). `-R`, agent forwarding aur X11 **mana**.
6. Vault lock hote hi naye connection ke liye phir unlock aur approval. "10 minute" wali yaad mit jayegi.
7. Local host key vault key se band (sealed) rahegi.
8. Listener sirf `127.0.0.1` par, constant-time token check, approval 2 minute me expire.
9. Passphrase save na ho ya server one-time code maange to saaf error (pehle version me).

## 6. Tests

- Galat ya bina token: kuch nahi milta.
- Locked vault: unlock ke bina koi connection nahi.
- Deny, timeout, band alias, anjaan alias: server se koi baat nahi hoti.
- ssh ki taraf se bheja user/host entry ko nahi badalta.
- `-R`, agent, X11 mana.
- Host key badalne par connection mana.
- Rate limit aur cooldown.
- Sync/import wali entry apne aap chalu nahi.
- SSH config: maujooda lines jaisi ki taisi rahein, dobara Add se duplicate na bane, Remove saaf ho, same naam par mana, kharab username se koi nayi setting na ghuse.
- Asli `ssh -G` se jaanch ki `Include` ke baad user ki purani settings waise hi chalti hain.
- In-process test server ke saath: command, exit code, sftp, `-L`/`-D`.
- Haath se: WSL par PowerShell, scp, git, VS Code.

## 7. Kaam ke hisse

1. **Core:** relay module, local listener, `ssh-proxy` mode, approval. Terminal se chalne lage.
2. **UI:** entry wala guide card, Settings switch, approval window.
3. **Pakka karna:** security review, WSL par poora test, installer/update jaanch.

## 8. Khatre jo pehle jaanchne hain

- `Program Files` jaise space wale path ke saath `ProxyCommand` (trial me path bina space ka tha).
- Update ke samay chalta `ssh-proxy` process installer ko rok sakta hai ya session kaat sakta hai.
- Terminal window ka size badalna (trial me nahi jaancha).
- Lambe, khaali pade connection.
- Dev build ka alag data folder aur exe path.

## 9. Trial se pata (WSL Ubuntu, Windows OpenSSH 9.5)

Chale: command, exit code, scp, tty, Ctrl+C, 6 ek saath connection, key login, poora VS Code Remote-SSH session. Nakli server par: sftp, git clone, `-L`, `-D`, 25 second ki approval deri.

## 10. Aapka faisla

**Vault lock hone par pehle se khule terminal session?**

- Suggest: **chalte rahein**, naye band. Auto-lock se VS Code ka kaam beech me nahi katega.
- Doosra: lock par sab kaat do (zyada sakht).

## 11. Banane ke baad kya badla

- Listener ek baar chalu hua to Notiq band hone tak sunta rehta hai; access off ho to har connection turant band kar deta hai.

- User ke kehne par: power button se on karte hi SSH config me link apne aap judta hai (backup pehle). Card me Unlink aur dobara Link ke button hain; power off par lines hat jati hain.

- Local host key **vault key se band nahi** hai (5.7). SSH ka pehla lena-dena unlock se pehle hota hai. Ye key kisi server me login nahi karti.
- Connection ka alag log nahi; sirf "last connected" samay (section 4).
- Approval alag window nahi, main window ke andar dialog hai.
- Entry me key save ho to key, warna password.
- Alias me dot mana, taaki `github.com` jaise asli naam ki jagah na le sake.
- Config block me teen `...Authentication no` lines: inke bina refuse hone par `ssh` user ki apni keys offer karke terminal me password maangta tha (asli test me pakda).
- "10 minute" wali manzoori entry + user + server + jump host tak hi, aur PC ke kisi bhi program ke liye hai.
- `ssh` band hote hi asli server ka connection bhi band; sawal ke beech me `ssh` chala jaye to sawal hat jata hai.
- Built-in terminal aur SFTP bhi ab server ke khud khole channel mana karte hain.
- Bacha hua: local vault hatane par SSH config ke blocks reh jate hain; settings file par signature nahi.
