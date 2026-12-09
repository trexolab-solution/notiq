//! "Scan QR code" in the extension's Codes tab: the popup sends a picture of the visible tab (a PNG, made smaller
//! and grey by the popup), this finds an `otpauth://totp/…` QR code in it and hands the link to the main window,
//! which asks the user where to save it (a login, or a new one). The secret never goes back to the extension: the
//! reply only says which account was found, so the popup can say so.
//!
//! `{op:"totp_scan", host, image:"data:image/png;base64,…"}` → `{ok:true, issuer, account}` | `{error}` with
//! `no_qr` (no QR code found), `not_totp` (a QR code, but not a 2FA one), `migration` (a Google Authenticator export,
//! which holds several accounts: not supported), `bad_image`, `bad_request`, `bad_host`.

use base64::Engine;
use serde_json::{json, Value};

/// Emitted to the main window: `{host, uri}`.
pub const TOTP_ADD_EVENT: &str = "autofill:totp-add";
/// Most pixels decoded (a 4K screen is 8.3 million).
const MAX_PIXELS: u64 = 12_000_000;
/// Longest otpauth link accepted.
const MAX_URI: usize = 2048;

/// The grey value of every pixel of a PNG, row by row, with its width and height.
pub fn png_luma(bytes: &[u8]) -> Result<(usize, usize, Vec<u8>), &'static str> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec.read_info().map_err(|_| "bad_image")?;
    let (w, h) = { let i = reader.info(); (i.width as usize, i.height as usize) };
    if w == 0 || h == 0 || (w as u64) * (h as u64) > MAX_PIXELS { return Err("bad_image"); }
    let mut buf = vec![0; reader.output_buffer_size().ok_or("bad_image")?];
    let out = reader.next_frame(&mut buf).map_err(|_| "bad_image")?;
    let channels = match out.color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => return Err("bad_image"), // expanded above
    };
    let mut luma = Vec::with_capacity(w * h);
    for y in 0..h {
        let row = &buf[y * out.line_size..y * out.line_size + w * channels];
        for px in row.chunks_exact(channels) {
            luma.push(if channels >= 3 { ((px[0] as u32 * 299 + px[1] as u32 * 587 + px[2] as u32 * 114) / 1000) as u8 } else { px[0] });
        }
    }
    Ok((w, h, luma))
}

/// The text of every QR code found in a grey picture.
pub fn find_qr_texts(w: usize, h: usize, luma: &[u8]) -> Vec<String> {
    let mut img = rqrr::PreparedImage::prepare_from_greyscale(w, h, |x, y| luma[y * w + x]);
    img.detect_grids().into_iter().filter_map(|g| g.decode().ok().map(|(_, text)| text)).collect()
}

pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) { out.push(v); i += 3; continue; }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Plain text for the popup: no control characters, at most 100 characters.
pub(crate) fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(100).collect::<String>().trim().to_string()
}

/// An `otpauth://totp/Issuer:account?secret=…&issuer=…` link that can make codes: `(issuer, account)`.
pub fn parse_totp_uri(uri: &str) -> Result<(String, String), &'static str> {
    if uri.len() > MAX_URI { return Err("not_totp"); }
    let lower = uri.to_ascii_lowercase();
    if lower.starts_with("otpauth-migration://") { return Err("migration"); }
    let rest = lower.strip_prefix("otpauth://totp/").map(|_| &uri["otpauth://totp/".len()..]).ok_or("not_totp")?;
    let (label, query) = rest.split_once('?').unwrap_or((rest, ""));
    let mut secret = None;
    let mut issuer_param = None;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        match k.to_ascii_lowercase().as_str() {
            "secret" => secret = Some(percent_decode(v)),
            "issuer" => issuer_param = Some(percent_decode(v)),
            _ => {}
        }
    }
    let secret = secret.ok_or("not_totp")?;
    let s: String = secret.chars().filter(|c| !matches!(c, ' ' | '=' | '-')).collect::<String>().to_ascii_uppercase();
    if s.len() < 16 || !s.chars().all(|c| matches!(c, 'A'..='Z' | '2'..='7')) { return Err("not_totp"); }
    let label = percent_decode(label);
    let (label_issuer, account) = match label.split_once(':') { Some((i, a)) => (Some(i.to_string()), a.to_string()), None => (None, label) };
    let issuer = issuer_param.filter(|i| !i.trim().is_empty()).or(label_issuer).unwrap_or_default();
    Ok((clean(&issuer), clean(&account)))
}

/// The first 2FA link among QR texts, with the most telling error when there is none.
pub fn pick_totp(texts: &[String]) -> Result<(String, String, String), &'static str> {
    if texts.is_empty() { return Err("no_qr"); }
    let mut err = "not_totp";
    for t in texts {
        match parse_totp_uri(t.trim()) {
            Ok((issuer, account)) => return Ok((t.trim().to_string(), issuer, account)),
            Err("migration") => err = "migration",
            Err(_) => {}
        }
    }
    Err(err)
}

/// Reads the request's picture: `(host, png bytes)`.
pub fn validate_scan(req: &Value) -> Result<(String, Vec<u8>), &'static str> {
    let host = req.get("host").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let data = req.get("image").and_then(|v| v.as_str()).ok_or("bad_request")?;
    let b64 = data.strip_prefix("data:image/png;base64,").ok_or("bad_image")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| "bad_image")?;
    Ok((host, bytes))
}

/// The whole op, minus showing the window: the reply, and the link for the main window when one was found.
pub fn scan(req: &Value) -> (Value, Option<Value>) {
    let run = || -> Result<(Value, Value), &'static str> {
        let (host, png) = validate_scan(req)?;
        let (w, h, luma) = png_luma(&png)?;
        let (uri, issuer, account) = pick_totp(&find_qr_texts(w, h, &luma))?;
        Ok((json!({ "ok": true, "issuer": issuer, "account": account }), json!({ "host": host, "uri": uri })))
    };
    match run() {
        Ok((reply, event)) => (reply, Some(event)),
        Err(e) => (json!({ "error": e }), None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_otpauth_links() {
        let (i, a) = parse_totp_uri("otpauth://totp/GitHub:alice%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DP&issuer=GitHub").unwrap();
        assert_eq!((i.as_str(), a.as_str()), ("GitHub", "alice@example.com"));
        let (i, a) = parse_totp_uri("otpauth://totp/Example:bob?secret=jbsw y3dp ehpk 3pxp").unwrap();
        assert_eq!((i.as_str(), a.as_str()), ("Example", "bob"));
        assert_eq!(parse_totp_uri("otpauth://hotp/X:y?secret=JBSWY3DPEHPK3PXP"), Err("not_totp"));
        assert_eq!(parse_totp_uri("otpauth://totp/X:y?secret=short"), Err("not_totp"));
        assert_eq!(parse_totp_uri("otpauth://totp/X:y"), Err("not_totp"));
        assert_eq!(parse_totp_uri("otpauth-migration://offline?data=abc"), Err("migration"));
        assert_eq!(parse_totp_uri("https://example.com"), Err("not_totp"));
    }

    #[test]
    fn picks_the_first_2fa_link_or_says_why_not() {
        assert_eq!(pick_totp(&[]), Err("no_qr"));
        assert_eq!(pick_totp(&["https://x".into()]), Err("not_totp"));
        assert_eq!(pick_totp(&["otpauth-migration://offline?data=a".into()]), Err("migration"));
        let uri = "otpauth://totp/A:b?secret=JBSWY3DPEHPK3PXP".to_string();
        assert_eq!(pick_totp(&["https://x".into(), uri.clone()]).unwrap().0, uri);
    }

    /// A PNG of `text` as a QR code (module = 4 px, with the usual quiet zone).
    fn qr_png(text: &str) -> Vec<u8> {
        let code = qrcode::QrCode::new(text.as_bytes()).unwrap();
        let n = code.width();
        let colors = code.to_colors();
        let (scale, quiet) = (4, 4);
        let size = (n + 2 * quiet) * scale;
        let mut px = vec![255u8; size * size];
        for y in 0..n {
            for x in 0..n {
                if colors[y * n + x] == qrcode::Color::Dark {
                    for dy in 0..scale { for dx in 0..scale { px[((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx] = 0; } }
                }
            }
        }
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, size as u32, size as u32);
            enc.set_color(png::ColorType::Grayscale);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().unwrap().write_image_data(&px).unwrap();
        }
        out
    }

    fn data_url(png: &[u8]) -> String { format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)) }

    #[test]
    fn scans_a_2fa_qr_code_in_a_picture() {
        let uri = "otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXPJBSWY3DP&issuer=GitHub";
        let (reply, ev) = scan(&json!({ "host": "github.com", "image": data_url(&qr_png(uri)) }));
        assert_eq!(reply, json!({ "ok": true, "issuer": "GitHub", "account": "alice" }));
        assert_eq!(ev.unwrap(), json!({ "host": "github.com", "uri": uri }));
        assert_eq!(scan(&json!({ "image": data_url(&qr_png("https://example.com")) })).0, json!({ "error": "not_totp" }));
    }

    #[test]
    fn refuses_what_is_not_a_png() {
        assert_eq!(validate_scan(&json!({ "host": "x.com" })).unwrap_err(), "bad_request");
        assert_eq!(validate_scan(&json!({ "image": "data:image/jpeg;base64,AA==" })).unwrap_err(), "bad_image");
        let (reply, ev) = scan(&json!({ "image": "data:image/png;base64,AAAA" }));
        assert_eq!(reply, json!({ "error": "bad_image" }));
        assert!(ev.is_none());
    }

    #[test]
    fn finds_no_qr_in_a_blank_picture() {
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, 64, 64);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().unwrap().write_image_data(&vec![255u8; 64 * 64 * 4]).unwrap();
        }
        let (w, h, luma) = png_luma(&out).unwrap();
        assert_eq!((w, h, luma.len()), (64, 64, 4096));
        assert_eq!(scan(&json!({ "host": "x.com", "image": data_url(&out) })).0, json!({ "error": "no_qr" }));
    }
}
