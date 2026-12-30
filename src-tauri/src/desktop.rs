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
        let visible = window.is_visible();
        let focused = window.is_focused();
        let hide = *visible.as_ref().unwrap_or(&false) && *focused.as_ref().unwrap_or(&true);
        // What the window said and what was done: the one line a "toggle
        // did nothing" report needs (S128.161.2 on the rig, 2026-11-22).
        log::info!("toggle: visible={visible:?} focused={focused:?} -> {}", if hide { "hide" } else { "show" });
        if hide {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
    #[cfg(mobile)]
    let _ = app;
}

/// Save where the window is, on the main thread. The plugin's save holds a
/// lock while it asks the main thread about the window, and a window that
/// moves takes that lock on the main thread: from any other thread the two
/// can wait for each other for good, and the app freezes.
#[cfg(desktop)]
pub fn save_window_place(app: &AppHandle) {
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let _ = handle.save_window_state(StateFlags::all());
    });
}

/// Run `f` once things go quiet: every `poke()` (a send on the answered
/// sender) restarts the wait, and `f` runs when `quiet` passes with none.
/// The window's place is saved this way (lib.rs): tauri-plugin-window-state
/// writes it only on a clean exit, so a logout, a shutdown or a kill lost
/// every move since the launch (found by the loom rig, 2026-11-23). One
/// thread, however many moves a drag sends.
pub fn after_quiet(quiet: std::time::Duration, f: impl Fn() + Send + 'static) -> std::sync::mpsc::Sender<()> {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            loop {
                match rx.recv_timeout(quiet) {
                    Ok(()) => continue,
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            f();
        }
    });
    tx
}

/// The paths in a file manager's copy: GNOME's x-special/gnome-copied-files
/// ("copy" or "cut", then one file:// link a line) or a text/uri-list.
/// Only file:// lines count, decoded to paths.
pub fn copied_file_paths(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter_map(|l| l.strip_prefix("file://"))
        .map(|rest| {
            // file:///home/a or file://localhost/home/a
            let path = rest.strip_prefix("localhost").unwrap_or(rest);
            crate::cli::percent_decode(path)
        })
        .filter(|p| p.starts_with('/'))
        .collect()
}

/// The files a file manager copied, read from the system clipboard past the
/// webview (0.8.4, story desktop-file-drop claim 137): WebKitGTK hands the
/// page nothing for such a paste, as for an image (native-clipboard.js).
/// GTK's clipboard is read on its own thread, the main one. Asked only on
/// the writer's own ctrl+V, when the paste arrived without its files.
#[cfg(all(desktop, target_os = "linux"))]
#[tauri::command]
pub async fn clipboard_file_paths(app: AppHandle) -> Vec<String> {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let asked = app.run_on_main_thread(move || {
        let clip = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        let mut text = String::new();
        for target in ["x-special/gnome-copied-files", "text/uri-list"] {
            if let Some(data) = clip.wait_for_contents(&gtk::gdk::Atom::intern(target)) {
                let bytes = data.data();
                if !bytes.is_empty() {
                    text = String::from_utf8_lossy(&bytes).into_owned();
                    break;
                }
            }
        }
        let _ = tx.send(text);
    });
    if asked.is_err() {
        return Vec::new();
    }
    let text = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap_or_default())
        .await
        .unwrap_or_default();
    copied_file_paths(&text)
}

/// Elsewhere the webview hands a paste's files over itself.
#[cfg(not(all(desktop, target_os = "linux")))]
#[tauri::command]
pub async fn clipboard_file_paths() -> Vec<String> {
    Vec::new()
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

/// While the row records a shortcut, every key goes to shizumu. Another app's
/// global shortcut is an X passive grab, and the X server hands those keys to
/// that app, never to the window in front: recording keys someone else held
/// waited on "press the keys…" with nothing to say (A16 rig 2026-11-23,
/// S122.124). An active keyboard grab outranks a passive one, as a desktop's
/// own keyboard settings take one to record, so the keys reach the row, and
/// set_global_shortcut can say they are already used. On Wayland the grab
/// covers this app's windows only, which is where the keys go anyway.
#[cfg(all(desktop, target_os = "linux"))]
#[tauri::command]
pub fn capture_keys(app: AppHandle, on: bool) -> Result<(), String> {
    use gtk::prelude::*;
    use tauri::Manager;
    let window = app.get_webview_window("main").ok_or("no main window")?;
    app.run_on_main_thread(move || {
        let Ok(gtk_window) = window.gtk_window() else { return };
        let Some(gdk_window) = gtk_window.window() else { return };
        let Some(seat) = gdk_window.display().default_seat() else { return };
        if on {
            let status = seat.grab(&gdk_window, gtk::gdk::SeatCapabilities::KEYBOARD, false, None, None, None);
            if status != gtk::gdk::GrabStatus::Success {
                log::warn!("keyboard grab for recording a shortcut: {status:?}");
            }
        } else {
            seat.ungrab();
        }
    })
    .map_err(|e| e.to_string())
}

/// Elsewhere the recorder already receives the keys in front.
#[cfg(any(mobile, all(desktop, not(target_os = "linux"))))]
#[tauri::command]
pub fn capture_keys(_on: bool) -> Result<(), String> {
    Ok(())
}

// ── start at login ─────────────────────────────────────────────────────

// On Linux shizumu keeps its own login entry (login_entry.rs): the
// plugin wrote ~/.config/autostart whatever XDG_CONFIG_HOME said, and in
// the flatpak it could not work at all. macOS and Windows keep the plugin.

#[cfg(all(desktop, target_os = "linux"))]
#[tauri::command]
pub fn get_start_at_login(app: AppHandle) -> bool {
    if crate::login_entry::in_flatpak_sandbox() {
        return read_setting(&app, crate::login_entry::FLATPAK_SETTING).as_deref() == Some("true");
    }
    crate::login_entry::native_is_enabled()
}

/// The login entry starts the app with `--hidden`, into the tray.
#[cfg(all(desktop, target_os = "linux"))]
#[tauri::command]
pub async fn set_start_at_login(app: AppHandle, enabled: bool) -> Result<bool, String> {
    if crate::login_entry::in_flatpak_sandbox() {
        let granted = crate::login_entry::portal_set(enabled).await?;
        let on = enabled && granted;
        write_setting(&app, crate::login_entry::FLATPAK_SETTING, if on { "true" } else { "false" })?;
        if enabled && !granted {
            return Err("the desktop did not allow shizumu to start at login".into());
        }
        return Ok(on);
    }
    crate::login_entry::native_set(enabled)
}

#[cfg(all(desktop, not(target_os = "linux")))]
#[tauri::command]
pub fn get_start_at_login(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// The login entry starts the app with `--hidden`, into the tray.
#[cfg(all(desktop, not(target_os = "linux")))]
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

    /// tauri-plugin-window-state's save holds its lock while it asks the main
    /// thread about the window, and the main thread takes that lock whenever
    /// the window moves. Saved from another thread, the two wait for each
    /// other for good: the app froze (27 Dec, seen on X11; from 0.8.4 to
    /// 1.0.3). So one function saves, and it does it on the main thread.
    #[test]
    fn the_windows_place_is_saved_on_the_main_thread_only() {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let call = concat!(".save_window", "_state(");
        let mut found = Vec::new();
        for f in std::fs::read_dir(src).unwrap().flatten() {
            let text = std::fs::read_to_string(f.path()).unwrap_or_default();
            for (at, _) in text.match_indices(call) {
                let before = &text[..at];
                let own = before.rfind("\npub fn ").map(|p| &before[p..]).unwrap_or("");
                found.push((
                    f.file_name().to_string_lossy().into_owned(),
                    own.starts_with("\npub fn save_window_place(") && own.contains(".run_on_main_thread("),
                ));
            }
        }
        assert_eq!(found, [("desktop.rs".to_string(), true)]);
    }

    #[test]
    fn a_burst_of_moves_saves_once_after_it_goes_quiet() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use std::time::Duration;
        let saves = Arc::new(AtomicUsize::new(0));
        let s = saves.clone();
        let poke = after_quiet(Duration::from_millis(60), move || { s.fetch_add(1, Ordering::SeqCst); });
        for _ in 0..20 { poke.send(()).unwrap(); std::thread::sleep(Duration::from_millis(5)); }
        assert_eq!(saves.load(Ordering::SeqCst), 0, "nothing is saved while the window still moves");
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(saves.load(Ordering::SeqCst), 1, "one save once it is still");
        poke.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(saves.load(Ordering::SeqCst), 2, "a later move saves again");
    }

    #[test]
    fn a_file_managers_copy_is_read_as_its_paths() {
        // GNOME's form: the verb first, then the links.
        assert_eq!(copied_file_paths("copy\nfile:///home/a/packing%20list.odt\nfile:///home/a/tides.txt"),
            vec!["/home/a/packing list.odt", "/home/a/tides.txt"]);
        // KDE's text/uri-list, with CRLF and a localhost host.
        assert_eq!(copied_file_paths("file://localhost/tmp/a.pdf\r\n"), vec!["/tmp/a.pdf"]);
        // A web link or words are no files: nothing to attach, said as none.
        assert!(copied_file_paths("https://example.com/a.pdf\nhello").is_empty());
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
