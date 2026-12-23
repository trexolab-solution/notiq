//! The small always-on-top window a root request is answered in, like the autofill prompt: the main window stays
//! where it is, and the focus goes back to where it was once nothing waits. Created on the first request and kept
//! hidden in between; its page shows it when it has something to ask.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};

pub const LABEL: &str = "sudo-prompt";
const WIDTH: f64 = 520.0;
/// Until the page says how tall its question is.
const HEIGHT: f64 = 660.0;
/// The page listens. Without it in time, the main window asks instead.
static READY: AtomicBool = AtomicBool::new(false);
const READY_WAIT: Duration = Duration::from_secs(8);

/// Set before the window is made, so that the main window never shows the same question meanwhile.
static ASKS: AtomicBool = AtomicBool::new(false);

/// Whether the small window is the one that asks.
pub fn asks() -> bool {
    ASKS.load(Ordering::Acquire)
}

/// Makes the window unless it is there. `fallback` runs when it can't be made or its page never loads.
pub fn open(app: &AppHandle, fallback: fn(&AppHandle)) {
    ASKS.store(true, Ordering::Release);
    let app = app.clone();
    // Off the main thread: building a window from inside an event handler can deadlock on Windows.
    std::thread::spawn(move || {
        static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        if app.get_webview_window(LABEL).is_some() {
            return;
        }
        READY.store(false, Ordering::Release);
        let built = tauri::WebviewWindowBuilder::new(&app, LABEL, tauri::WebviewUrl::App("index.html#/sudo-prompt".into()))
            .title(if crate::profile::IS_DEV { "Notiq Dev Root Approval" } else { "Notiq Root Approval" })
            .inner_size(WIDTH, HEIGHT)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .shadow(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .background_color(tauri::window::Color(15, 23, 42, 255))
            .center()
            .build();
        if built.is_ok() {
            crate::capture_shield::refresh(&app);
            let until = std::time::Instant::now() + READY_WAIT;
            while !READY.load(Ordering::Acquire) && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(50));
            }
            if READY.load(Ordering::Acquire) {
                return;
            }
            if let Some(w) = app.get_webview_window(LABEL) {
                let _ = w.destroy();
            }
        }
        ASKS.store(false, Ordering::Release);
        fallback(&app);
    });
}

fn own(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == LABEL { Ok(()) } else { Err("Not available here.".into()) }
}

#[tauri::command]
pub fn sudo_prompt_ready(window: WebviewWindow) -> Result<(), String> {
    own(&window)?;
    READY.store(true, Ordering::Release);
    Ok(())
}

/// As tall as what it asks, so no gap is left; never taller than the screen, where the question scrolls.
#[tauri::command]
pub fn sudo_prompt_fit(height: f64, window: WebviewWindow) -> Result<(), String> {
    own(&window)?;
    let room = window.current_monitor().ok().flatten()
        .map(|m| f64::from(m.work_area().size.height) / m.scale_factor() - 40.0);
    window.set_size(tauri::LogicalSize::new(WIDTH, fitted(height, room.unwrap_or(HEIGHT)))).map_err(|e| e.to_string())?;
    window.center().map_err(|e| e.to_string())
}

fn fitted(wanted: f64, room: f64) -> f64 {
    let wanted = if wanted.is_finite() { wanted.ceil() } else { HEIGHT };
    wanted.min(room).max(240.0)
}

/// There is something to ask: on screen, on the monitor in use, with the focus.
#[tauri::command]
pub fn sudo_prompt_show(window: WebviewWindow) -> Result<(), String> {
    own(&window)?;
    if window.is_visible().unwrap_or(false) {
        return Ok(());
    }
    crate::autofill::remember_prev_foreground(&window);
    let _ = window.center();
    let _ = window.set_always_on_top(true);
    let _ = window.show();
    window.set_focus().map_err(|e| e.to_string())
}

/// Nothing waits any more: out of the way, and the focus back to where it was.
#[tauri::command]
pub fn sudo_prompt_hide(window: WebviewWindow) -> Result<(), String> {
    own(&window)?;
    if !window.is_visible().unwrap_or(false) {
        return Ok(());
    }
    let had_focus = window.is_focused().unwrap_or(false);
    window.hide().map_err(|e| e.to_string())?;
    let prev = crate::autofill::take_prev_foreground();
    if had_focus {
        crate::autofill::restore_foreground(prev);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_window_follows_its_question_within_the_screen() {
        assert_eq!(super::fitted(540.2, 1000.0), 541.0);
        assert_eq!(super::fitted(1400.0, 1000.0), 1000.0);
        assert_eq!(super::fitted(0.0, 1000.0), 240.0);
        assert_eq!(super::fitted(f64::NAN, 1000.0), 660.0);
    }
}
