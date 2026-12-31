//! One approved replacement. No shell interpolation, path arguments or persistent service.
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::CString,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, BufRead, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const LIMIT: usize = 2 * 1024 * 1024;
#[cfg(test)]
mod tests;
type Result<T> = std::result::Result<T, &'static str>;
type Attributes = BTreeMap<CString, Vec<u8>>;

fn ensure(condition: bool, reason: &'static str) -> Result<()> {
    if condition {
        Ok(())
    } else {
        Err(reason)
    }
}

// Linux limits both an xattr value and the entire name list to 64 KiB.
// Never silently omit attributes, including ACLs and security labels.
fn attributes(file: &File) -> Result<Attributes> {
    let fd = file.as_raw_fd();
    let mut names = vec![0u8; 65536];
    // SAFETY: fd is borrowed from file, and the kernel can write only the provided buffer.
    let n = unsafe { libc::flistxattr(fd, names.as_mut_ptr().cast(), names.len()) };
    ensure(n >= 0, "unsafe")?;
    let mut attrs = BTreeMap::new();
    let mut total = 0;
    for key in names[..n as usize]
        .split(|&b| b == 0)
        .filter(|k| !k.is_empty())
    {
        ensure(
            !matches!(
                key,
                b"security.capability" | b"security.ima" | b"security.evm"
            ),
            "unsafe",
        )?;
        let name = CString::new(key).map_err(|_| "unsafe")?;
        let mut value = vec![0u8; 65536];
        // SAFETY: name is NUL-terminated, the output buffer is valid for value.len() bytes.
        let size =
            unsafe { libc::fgetxattr(fd, name.as_ptr(), value.as_mut_ptr().cast(), value.len()) };
        ensure(size >= 0, "unsafe")?;
        total += size as usize;
        ensure(total <= 4 * LIMIT, "unsafe")?;
        value.truncate(size as usize);
        value.shrink_to_fit();
        attrs.insert(name, value);
    }
    Ok(attrs)
}

fn preserve(file: &File, old: &Metadata, attrs: &Attributes) -> Result<()> {
    let fd = file.as_raw_fd();
    // SAFETY: fd remains open for the duration of the operation.
    ensure(
        unsafe { libc::fchown(fd, old.uid(), old.gid()) } == 0,
        "failed",
    )?;
    file.set_permissions(fs::Permissions::from_mode(old.mode() & 0o777))
        .map_err(|_| "failed")?;
    let inherited = attributes(file)?;
    for key in inherited.keys().filter(|key| !attrs.contains_key(*key)) {
        // SAFETY: fd and the NUL-terminated key live through the call.
        ensure(
            unsafe { libc::fremovexattr(fd, key.as_ptr()) } == 0,
            "unsafe",
        )?;
    }
    for (key, value) in attrs {
        if inherited.get(key) != Some(value) {
            // SAFETY: both key and value are borrowed and remain valid for the call.
            let status =
                unsafe { libc::fsetxattr(fd, key.as_ptr(), value.as_ptr().cast(), value.len(), 0) };
            ensure(status == 0, "unsafe")?;
        }
    }
    let new = file.metadata().map_err(|_| "failed")?;
    ensure(
        (new.uid(), new.gid(), new.mode()) == (old.uid(), old.gid(), old.mode())
            && attributes(file)? == *attrs,
        "unsafe",
    )
}

fn unchanged(a: &Metadata, b: &Metadata) -> Result<()> {
    let rev = |m: &Metadata| {
        (
            m.dev(),
            m.ino(),
            m.size(),
            m.ctime(),
            m.ctime_nsec(),
            m.mtime(),
            m.mtime_nsec(),
        )
    };
    ensure(rev(a) == rev(b), "changed")
}

fn validate(candidate: &Path) -> Result<()> {
    let mut child = Command::new("/usr/sbin/sshd")
        .args(["-t", "-f"])
        .arg(candidate)
        .current_dir("/")
        .env_clear()
        .env("LANG", "C")
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "validation")?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return ensure(status.success(), "validation"),
            Ok(None) if start.elapsed() < Duration::from_secs(8) => {
                std::thread::sleep(Duration::from_millis(40))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("validation");
            }
        }
    }
}

struct Candidate(PathBuf);
impl Drop for Candidate {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn save(name: &str, expected: &str, data: &[u8]) -> Result<u32> {
    // SAFETY: geteuid has no pointer arguments.
    ensure(unsafe { libc::geteuid() } == 0, "unsafe")?;
    ensure(
        name.starts_with('/')
            && name.len() <= 4096
            && !name.chars().any(char::is_control)
            && name[1..].split('/').all(|p| !matches!(p, "" | "." | ".."))
            && !matches!(name.split('/').nth(1), Some("proc" | "sys" | "dev")),
        "unsafe",
    )?;
    let path = Path::new(name);
    let parent = path.parent().ok_or("unsafe")?;
    // Walk from / downwards, so each component is trusted before resolving its child.
    let mut dir = PathBuf::new();
    for part in parent.components() {
        dir.push(part);
        let m = fs::symlink_metadata(&dir).map_err(|_| "unsafe")?;
        ensure(
            m.is_dir() && m.uid() == 0 && m.mode() & 0o022 == 0,
            "unsafe",
        )?;
    }
    let m = fs::symlink_metadata(path).map_err(|_| "changed")?;
    ensure(
        m.is_file()
            && m.uid() == 0
            && m.nlink() == 1
            && m.mode() & 0o7022 == 0
            && m.len() <= LIMIT as u64,
        "unsafe",
    )?;
    let old = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "failed")?;
    unchanged(&m, &old.metadata().map_err(|_| "changed")?)?;
    let mut original = Vec::new();
    (&old)
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut original)
        .map_err(|_| "failed")?;
    ensure(original.len() <= LIMIT && !original.contains(&0), "unsafe")?;
    ensure(
        format!("{:x}", Sha256::digest(&original)) == expected,
        "changed",
    )?;
    let attrs = attributes(&old)?;

    let mut nonce = [0u8; 16];
    File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut nonce))
        .map_err(|_| "failed")?;
    let tmp = parent.join(format!(".notiq-{:032x}", u128::from_ne_bytes(nonce)));
    let mut out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|_| "failed")?;
    let tmp = Candidate(tmp);
    out.write_all(data).map_err(|_| "failed")?;
    if name == "/etc/ssh/sshd_config" {
        validate(&tmp.0)?;
    }
    preserve(&out, &m, &attrs)?;
    out.sync_all().map_err(|_| "failed")?;
    let timestamp =
        u32::try_from(out.metadata().map_err(|_| "failed")?.mtime()).map_err(|_| "failed")?;
    unchanged(&m, &fs::symlink_metadata(path).map_err(|_| "changed")?)?;
    fs::rename(&tmp.0, path).map_err(|_| "failed")?;
    Ok(timestamp)
}

fn request() -> Result<u32> {
    let mut input = io::stdin().lock();
    let mut line = Vec::new();
    (&mut input)
        .take(32768)
        .read_until(b'\n', &mut line)
        .map_err(|_| "incomplete")?;
    ensure(line.ends_with(b"\n"), "incomplete")?;
    let header: serde_json::Value = serde_json::from_slice(&line).map_err(|_| "incomplete")?;
    let size = header["size"].as_u64().ok_or("incomplete")?;
    ensure(size <= LIMIT as u64, "unsafe")?;
    let mut data = Vec::new();
    input
        .take(size + 1)
        .read_to_end(&mut data)
        .map_err(|_| "incomplete")?;
    ensure(
        data.len() as u64 == size && !data.contains(&0),
        "incomplete",
    )?;
    save(
        header["path"].as_str().ok_or("unsafe")?,
        header["expected"].as_str().ok_or("unsafe")?,
        &data,
    )
}

fn main() {
    println!("NOTIQ_READY");
    if io::stdout().flush().is_err() {
        return;
    }
    match request() {
        Ok(time) => println!("OK {time}"),
        Err(reason) => println!("ERR {reason}"),
    }
}
