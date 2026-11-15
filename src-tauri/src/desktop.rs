//! The desktop app as a citizen of its desktop (0.8.3): one running copy
//! that takes a second launch's arguments, shizumu:// links, the global
//! shortcut the writer chose, and start at login.
//!
//! Window actions (toggle, show, hidden) are done here. Everything that
//! concerns a page is QUEUED and the page is told to come and take it
//! (`desktop://actions`), because the first launch's own flags arrive
//! before the webview listens: an event fired then would be lost, a queue
//! drained by `take_desktop_actions` is not. src/lib/desktop-actions.js
//! says what each action means for the page.

use crate::cli::Action;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// Actions waiting for the page.
#[derive(Default)]
pub struct PendingActions(pub Mutex<Vec<Action>>);

pub const ACTIONS_EVENT: &str = "desktop://actions";

/// Perform a launch's actions: the window's here, the page's queued.
pub fn perform(app: &AppHandle, actions: Vec<Action>) {
    let mut for_page = Vec::new();
    for action in actions {
        match action {
            Action::Toggle => toggle_main_window(app),
            Action::Show => show_main_window(app),
            Action::Hidden => {}
            Action::Unknown(what) => {
                // A launch refuses its own unknown actions in its own
                // terminal before it reaches here (lib.rs, cli::refusal);
                // this is a running copy hearing one some other way (an
                // old binary's launch): logged, nothing done.
                log::warn!("launch action not understood: {what}");
            }
            other => for_page.push(other),
        }
    }
    if for_page.is_empty() {
        return;
    }
    show_main_window(app);
    if let Some(pending) = app.try_state::<PendingActions>() {
        if let Ok(mut q) = pending.0.lock() {
            q.extend(for_page);
        }
    }
    let _ = app.emit(ACTIONS_EVENT, ());
}

/// The page takes what is waiting for it, once.
#[tauri::command]
pub fn take_desktop_actions(pending: tauri::State<'_, PendingActions>) -> Vec<Action> {
    pending.0.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default()
}

/// The phone has one window and it is always in front, so these do nothing
/// there (tauri's mobile window has no show, hide or focus).
pub fn show_main_window(app: &AppHandle) {
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    #[cfg(mobile)]
    let _ = app;
}

pub fn toggle_main_window(app: &AppHandle) {
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(true) {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
    #[cfg(mobile)]
    let _ = app;
}

/// Does a login start stay in the tray? Only when it was asked to start
/// hidden (`--hidden`, the login entry's flag) and the writer keeps shizumu
/// in the tray; otherwise the window opens.
pub fn login_start_hidden(asked_hidden: bool, close_to_tray: bool) -> bool {
    asked_hidden && close_to_tray
}

// ── the global shortcut ─────────────────────────────────────────────

/// The setting's key. Local-only (op_log LOCAL_ONLY_SETTINGS): each
/// machine has its own window manager and its own keys taken.
pub const SHORTCUT_KEY: &str = "global_shortcut";
pub const SHORTCUT_OFF: &str = "off";
pub const SHORTCUT_DEFAULT: &str = "super+shift+w";

/// Where the default is off, and why, in the row's words.
pub const HYPRLAND_REASON: &str = "off on hyprland: omarchy's omawrite already holds super+shift+w. bind a key to 'shizumu --toggle' instead";

/// Is this session Hyprland (Omarchy's compositor)? Read from the two
/// variables Hyprland sets; pure so the rule has a test.
pub fn is_hyprland(current_desktop: Option<&str>, hyprland_signature: Option<&str>) -> bool {
    hyprland_signature.map(|s| !s.is_empty()).unwrap_or(false)
        || current_desktop
            .map(|d| d.split(':').any(|p| p.eq_ignore_ascii_case("hyprland")))
            .unwrap_or(false)
}

/// The shortcut in force: the writer's choice when there is one, else the
/// default, which is off on Hyprland.
pub fn effective_shortcut(stored: Option<&str>, hyprland: bool) -> String {
    match stored.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s.to_ascii_lowercase(),
        None if hyprland => SHORTCUT_OFF.to_string(),
        None => SHORTCUT_DEFAULT.to_string(),
    }
}

fn session_is_hyprland() -> bool {
    is_hyprland(
        std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(),
        std::env::var("HYPRLAND_INSTANCE_SIGNATURE").ok().as_deref(),
    )
}

#[cfg(desktop)]
fn read_setting(app: &AppHandle, key: &str) -> Option<String> {
    use rusqlite::OptionalExtension;
    let db = app.try_state::<crate::db::Db>()?;
    let conn = db.lock().ok()?;
    conn.query_row("SELECT value FROM settings WHERE key = ?", [key], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}

#[cfg(desktop)]
fn write_setting(app: &AppHandle, key: &str, value: &str) -> Result<(), String> {
    let db = app.try_state::<crate::db::Db>().ok_or("no database")?;
    let conn = db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// What the settings row shows.
#[derive(serde::Serialize)]
pub struct ShortcutState {
    /// "super+shift+w", or "off".
    pub value: String,
    /// Why it is off when the writer did not choose that, else null.
    pub reason: Option<String>,
}

#[cfg(desktop)]
fn register(app: &AppHandle, accel: &str) -> Result<(), String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
    let shortcut: Shortcut = accel.parse().map_err(|e| format!("not a shortcut: {e}"))?;
    app.global_shortcut().register(shortcut).map_err(|e| e.to_string())
}

/// Register the shortcut in force at startup. A refusal is logged; the
/// row reports it when the writer next looks.
#[cfg(desktop)]
pub fn register_at_startup(app: &AppHandle) {
    let value = effective_shortcut(read_setting(app, SHORTCUT_KEY).as_deref(), session_is_hyprland());
    if value == SHORTCUT_OFF {
        return;
    }
    if let Err(e) = register(app, &value) {
        log::warn!("global shortcut {value} not registered: {e}");
    }
}

#[cfg(desktop)]
#[tauri::command]
pub fn get_global_shortcut(app: AppHandle) -> ShortcutState {
    let stored = read_setting(&app, SHORTCUT_KEY);
    let hyprland = session_is_hyprland();
    let value = effective_shortcut(stored.as_deref(), hyprland);
    let reason = (stored.is_none() && hyprland).then(|| HYPRLAND_REASON.to_string());
    ShortcutState { value, reason }
}

/// Change the shortcut, or turn it off with "off". A shortcut the system
/// refuses leaves the old one registered and says so.
#[cfg(desktop)]
#[tauri::command]
pub fn set_global_shortcut(app: AppHandle, accel: String) -> Result<ShortcutState, String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let next = accel.trim().to_ascii_lowercase();
    let old = effective_shortcut(read_setting(&app, SHORTCUT_KEY).as_deref(), session_is_hyprland());
    if next == old {
        return Ok(ShortcutState { value: next, reason: None });
    }
    let _ = app.global_shortcut().unregister_all();
    if next != SHORTCUT_OFF {
        if let Err(e) = register(&app, &next) {
            if old != SHORTCUT_OFF {
                let _ = register(&app, &old);
            }
            return Err(format!("{next} is already used by something else ({e}); {old} is kept"));
        }
    }
    write_setting(&app, SHORTCUT_KEY, &next)?;
    Ok(ShortcutState { value: next, reason: None })
}

// ── start at login ─────────────────────────────────────────────────────

#[cfg(desktop)]
#[tauri::command]
pub fn get_start_at_login(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// The login entry starts the app with `--hidden`, into the tray.
#[cfg(desktop)]
#[tauri::command]
pub fn set_start_at_login(app: AppHandle, enabled: bool) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    if enabled { launcher.enable() } else { launcher.disable() }.map_err(|e| e.to_string())?;
    launcher.is_enabled().map_err(|e| e.to_string())
}

// Mobile stubs: the commands are registered on every target (lib.rs's
// one handler list); a phone has no global shortcut and no login entry.
#[cfg(mobile)]
#[tauri::command]
pub fn get_global_shortcut() -> ShortcutState {
    ShortcutState { value: SHORTCUT_OFF.to_string(), reason: None }
}
#[cfg(mobile)]
#[tauri::command]
pub fn set_global_shortcut(_accel: String) -> Result<ShortcutState, String> {
    Err("a phone has no global shortcut".into())
}
#[cfg(mobile)]
#[tauri::command]
pub fn get_start_at_login() -> bool {
    false
}
#[cfg(mobile)]
#[tauri::command]
pub fn set_start_at_login(_enabled: bool) -> Result<bool, String> {
    Err("a phone has no login entry".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_login_start_stays_in_the_tray_only_with_close_to_tray() {
        assert!(login_start_hidden(true, true));
        // No tray to come back from: the window opens.
        assert!(!login_start_hidden(true, false));
        assert!(!login_start_hidden(false, true));
    }

    #[test]
    fn hyprland_is_read_from_either_variable() {
        assert!(is_hyprland(Some("Hyprland"), None));
        assert!(is_hyprland(Some("ubuntu:Hyprland"), None));
        assert!(is_hyprland(None, Some("abc_123")));
        assert!(!is_hyprland(Some("GNOME"), None));
        assert!(!is_hyprland(Some("KDE"), Some("")));
        assert!(!is_hyprland(None, None));
    }

    #[test]
    fn the_default_is_super_shift_w_except_on_hyprland() {
        assert_eq!(effective_shortcut(None, false), "super+shift+w");
        // Omarchy's Omawrite holds Super+Shift+W there; the row says why.
        assert_eq!(effective_shortcut(None, true), "off");
    }

    #[test]
    fn the_writers_choice_wins_everywhere() {
        assert_eq!(effective_shortcut(Some("Ctrl+Alt+J"), true), "ctrl+alt+j");
        assert_eq!(effective_shortcut(Some("off"), false), "off");
        // An empty stored value is no choice at all.
        assert_eq!(effective_shortcut(Some("  "), false), "super+shift+w");
    }
}
