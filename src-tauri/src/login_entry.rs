//! Start at login on Linux (0.8.3's setting, story S126), done by shizumu
//! itself instead of tauri-plugin-autostart, for two reasons found on
//! 2026-11-23:
//!
//! - the plugin (auto-launch) writes `$HOME/.config/autostart` and ignores
//!   `XDG_CONFIG_HOME`, which the XDG autostart spec names as the place;
//! - inside the flatpak, that folder is out of the sandbox's reach and the
//!   entry's Exec would name `/app/bin/...`, which the host cannot run, so
//!   the setting could never work there. A flatpak asks the desktop instead,
//!   through the Background portal (org.freedesktop.portal.Background).
//!
//! macOS and Windows keep the plugin (desktop.rs).

use std::path::{Path, PathBuf};

/// The entry's file name, the one 0.8.3's plugin wrote too (its app name),
/// so an entry made by 0.8.3 is the one this finds and removes.
pub const ENTRY: &str = "shizumu.desktop";

/// The local-only setting that remembers the flatpak's choice: the portal
/// grants autostart but has no way to ask whether it is on.
pub const FLATPAK_SETTING: &str = "start_at_login";

/// Is this the flatpak's sandbox? `/.flatpak-info` is there only inside
/// one; FLATPAK_ID alone is not enough (the rig sets it outside any).
pub fn in_flatpak_sandbox() -> bool {
    Path::new("/.flatpak-info").exists()
}

/// The autostart folder: `$XDG_CONFIG_HOME/autostart` when that is an
/// absolute path, else `~/.config/autostart` (the XDG spec's default).
pub fn autostart_dir(xdg_config_home: Option<&str>, home: Option<&str>) -> Option<PathBuf> {
    match xdg_config_home.filter(|v| !v.is_empty() && Path::new(v).is_absolute()) {
        Some(c) => Some(Path::new(c).join("autostart")),
        None => home.filter(|h| !h.is_empty()).map(|h| Path::new(h).join(".config").join("autostart")),
    }
}

/// An Exec argument, quoted as the desktop entry spec asks when it holds a
/// space or a reserved character.
pub fn exec_quote(arg: &str) -> String {
    const RESERVED: &[char] = &[' ', '\t', '\n', '"', '\'', '\\', '>', '<', '~', '|', '&', ';', '$', '*', '?', '#', '(', ')', '`'];
    if !arg.contains(RESERVED) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    for c in arg.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// The login entry: this binary started `--hidden`, into the tray when
/// close to tray is on (desktop.rs login_start_hidden).
pub fn entry_text(exe: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nVersion=1.0\nName=shizumu\nComment=shizumu at login\nExec={} --hidden\nStartupNotify=false\nTerminal=false\n",
        exec_quote(exe)
    )
}

/// The folders to look in: the spec's, and `~/.config/autostart` when
/// XDG_CONFIG_HOME points elsewhere (where 0.8.3's plugin wrote).
fn dirs_from_env() -> (Option<PathBuf>, Option<PathBuf>) {
    let xdg = std::env::var("XDG_CONFIG_HOME").ok();
    let home = std::env::var("HOME").ok();
    let spec = autostart_dir(xdg.as_deref(), home.as_deref());
    let legacy = autostart_dir(None, home.as_deref()).filter(|l| Some(l) != spec.as_ref());
    (spec, legacy)
}

/// Is there a login entry for shizumu (outside a sandbox)?
pub fn native_is_enabled() -> bool {
    is_enabled_in(dirs_from_env().0.as_deref())
}

pub fn is_enabled_in(spec: Option<&Path>) -> bool {
    spec.map(|d| d.join(ENTRY).is_file()).unwrap_or(false)
}

/// Write or remove the login entry (outside a sandbox). Removing also
/// removes 0.8.3's, wherever it wrote it.
pub fn native_set(enabled: bool) -> Result<bool, String> {
    let (spec, legacy) = dirs_from_env();
    let exe = std::env::current_exe().map_err(|e| format!("cannot find shizumu's own program: {e}"))?;
    set_in(spec.as_deref(), legacy.as_deref(), &exe.to_string_lossy(), enabled)
}

/// native_set on given folders and program: what a test drives.
pub fn set_in(spec: Option<&Path>, legacy: Option<&Path>, exe: &str, enabled: bool) -> Result<bool, String> {
    let dir = spec.ok_or("no home folder to keep a login entry in")?;
    let file = dir.join(ENTRY);
    if enabled {
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
        std::fs::write(&file, entry_text(exe)).map_err(|e| format!("cannot write {}: {e}", file.display()))?;
    } else {
        for f in [Some(file.clone()), legacy.map(|l| l.join(ENTRY))].into_iter().flatten() {
            match std::fs::remove_file(&f) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("cannot remove {}: {e}", f.display())),
            }
        }
    }
    Ok(is_enabled_in(Some(dir)))
}

/// Ask the desktop, through the Background portal, to start shizumu at
/// login (`enabled`) or not. Answers what the desktop granted.
pub async fn portal_set(enabled: bool) -> Result<bool, String> {
    use std::collections::HashMap;
    use zbus::zvariant::{OwnedValue, Value};

    let conn = zbus::Connection::session().await.map_err(|e| format!("no session bus: {e}"))?;
    // The request's path is known before the call (handle_token), so the
    // answer cannot arrive before we listen for it.
    let token = format!("shizumu{}", std::process::id());
    let sender = conn.unique_name().map(|n| n.trim_start_matches(':').replace('.', "_")).ok_or("no bus name")?;
    let path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
    let request = zbus::Proxy::new(&conn, "org.freedesktop.portal.Desktop", path.as_str(), "org.freedesktop.portal.Request")
        .await
        .map_err(|e| format!("portal request: {e}"))?;
    let mut answers = request.receive_signal("Response").await.map_err(|e| format!("portal request: {e}"))?;

    let mut options: HashMap<&str, Value> = HashMap::new();
    options.insert("handle_token", Value::from(token.as_str()));
    options.insert("reason", Value::from("start shizumu when you log in"));
    options.insert("autostart", Value::from(enabled));
    options.insert("commandline", Value::from(vec!["app.shizumu.Shizumu", "--hidden"]));
    let background = zbus::Proxy::new(&conn, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.Background")
        .await
        .map_err(|e| format!("background portal: {e}"))?;
    let _: zbus::zvariant::OwnedObjectPath = background
        .call("RequestBackground", &("", options))
        .await
        .map_err(|e| format!("the desktop refused the request: {e}"))?;

    use futures_util::StreamExt;
    let msg = tokio::time::timeout(std::time::Duration::from_secs(120), answers.next())
        .await
        .map_err(|_| "the desktop did not answer".to_string())?
        .ok_or("the desktop did not answer")?;
    let (code, results): (u32, HashMap<String, OwnedValue>) = msg.body().deserialize().map_err(|e| format!("the desktop's answer: {e}"))?;
    if code != 0 {
        return Err("the desktop did not allow it".into());
    }
    let granted = results
        .get("autostart")
        .and_then(|v| bool::try_from(v).ok())
        .unwrap_or(false);
    Ok(granted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_entry_goes_where_xdg_config_home_says() {
        // The XDG autostart spec's place; the plugin wrote ~/.config/autostart
        // whatever it said, which reached the writer's own login from a
        // profile meant to be apart (the loom rig, 2026-11-23).
        assert_eq!(autostart_dir(Some("/tmp/p"), Some("/home/a")), Some(PathBuf::from("/tmp/p/autostart")));
        assert_eq!(autostart_dir(None, Some("/home/a")), Some(PathBuf::from("/home/a/.config/autostart")));
        // An empty or relative XDG_CONFIG_HOME is to be ignored (the spec).
        assert_eq!(autostart_dir(Some(""), Some("/home/a")), Some(PathBuf::from("/home/a/.config/autostart")));
        assert_eq!(autostart_dir(Some("rel"), Some("/home/a")), Some(PathBuf::from("/home/a/.config/autostart")));
        // No home and no config folder: nowhere to keep an entry, said as none.
        assert_eq!(autostart_dir(None, None), None);
    }

    #[test]
    fn the_entry_starts_this_program_hidden() {
        let t = entry_text("/usr/bin/shizumu");
        assert!(t.contains("\nExec=/usr/bin/shizumu --hidden\n"), "{t}");
        assert!(t.starts_with("[Desktop Entry]\n"));
    }

    #[test]
    fn turning_it_on_writes_the_entry_and_off_removes_it_and_0_8_3s() {
        let root = std::env::temp_dir().join(format!("login-entry-{}", std::process::id()));
        let (spec, legacy) = (root.join("cfg/autostart"), root.join("home/.config/autostart"));
        let _ = std::fs::remove_dir_all(&root);
        assert!(!is_enabled_in(Some(&spec)), "a fresh start has no entry");
        assert_eq!(set_in(Some(&spec), Some(&legacy), "/usr/bin/shizumu", true), Ok(true));
        assert!(std::fs::read_to_string(spec.join(ENTRY)).unwrap().contains("Exec=/usr/bin/shizumu --hidden"));
        assert!(!legacy.join(ENTRY).exists(), "nothing is written outside XDG_CONFIG_HOME");
        // 0.8.3's plugin wrote its entry in ~/.config/autostart: off removes it too.
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join(ENTRY), entry_text("/usr/bin/shizumu")).unwrap();
        assert_eq!(set_in(Some(&spec), Some(&legacy), "/usr/bin/shizumu", false), Ok(false));
        assert!(!spec.join(ENTRY).exists() && !legacy.join(ENTRY).exists());
        // Off when it is already off is nothing to do, not an error.
        assert_eq!(set_in(Some(&spec), Some(&legacy), "/usr/bin/shizumu", false), Ok(false));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_program_path_with_a_space_is_quoted_as_the_spec_asks() {
        assert_eq!(exec_quote("/opt/my apps/shizumu"), "\"/opt/my apps/shizumu\"");
        assert_eq!(exec_quote("/opt/a$b"), "\"/opt/a\\$b\"");
        assert_eq!(exec_quote("/usr/bin/shizumu"), "/usr/bin/shizumu");
    }
}
