//! What a launch asks for (0.8.3, stories desktop-one-instance and
//! desktop-shizumu-links): command-line flags and shizumu:// links, turned
//! into one list of actions the running app performs.
//!
//! Pure on purpose (CLAUDE.md's first testing rule): the single-instance
//! callback, the first launch's own argv and the deep-link handler all hand
//! their strings here, and only `main`'s wiring touches the window.
//!
//! Flags: `--toggle`, `--new-page`, `--capture <text>` (or
//! `--capture=<text>`), `--hidden` (start in the tray; what start at login
//! launches). `--dbus-service` (the D-Bus activation file's) is accepted and
//! means nothing here. Links: `shizumu://today`, `shizumu://new`,
//! `shizumu://page/<id>`, `shizumu://pin/<id>`, `shizumu://capture?text=…`.
//! A bare file path is a file to open (the desktop entry's `%U`).
//! Anything else is `Unknown`, so the caller can print the usage note and
//! do nothing else.

use serde::Serialize;

/// One thing a launch asked the app to do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "kebab-case")]
pub enum Action {
    /// Show the window if hidden, hide it if shown.
    Toggle,
    /// Bring the window forward (a second launch with no flags).
    Show,
    /// Start in the tray, without taking focus.
    Hidden,
    /// Open today's page.
    Today,
    /// Start a new page.
    NewPage,
    /// Add text to today's page through the normal save.
    Capture(String),
    /// Open the page with this id.
    Page(String),
    /// Open the page this pin came from, the pin's block revealed.
    Pin(String),
    /// A file handed to the app (the desktop entry's `%U`).
    File(String),
    /// Something this build does not understand; the usage note is printed.
    Unknown(String),
}

pub const USAGE: &str = "usage: shizumu [--toggle | --new-page | --capture <text> | --hidden] [shizumu://today | shizumu://new | shizumu://page/<id> | shizumu://pin/<id>]";

/// The note a launch prints, in its own terminal, when it asked for an
/// action this app does not know; None when every action is known. The
/// launch then exits without starting or reaching the running copy, so it
/// changes nothing (claim 148): the running copy's stderr is not the
/// terminal the writer typed into.
pub fn refusal(actions: &[Action]) -> Option<String> {
    let unknown: Vec<&str> = actions.iter().filter_map(|a| match a { Action::Unknown(w) => Some(w.as_str()), _ => None }).collect();
    if unknown.is_empty() {
        return None;
    }
    Some(format!("shizumu: not understood: {}\n{}", unknown.join(" "), USAGE))
}

/// Turn a launch's arguments (without the program name) into actions.
/// No arguments at all means "show": a second launch brings the window
/// forward instead of opening a second copy on the same database.
pub fn parse_args<S: AsRef<str>>(args: &[S]) -> Vec<Action> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_ref();
        match a {
            "--toggle" => out.push(Action::Toggle),
            "--new-page" => out.push(Action::NewPage),
            "--hidden" => out.push(Action::Hidden),
            "--dbus-service" => {}
            "--capture" => {
                // The text is the next argument; a flag with nothing after it
                // asked for nothing.
                match args.get(i + 1).map(|s| s.as_ref()) {
                    Some(t) if !t.starts_with("--") => {
                        if !t.trim().is_empty() {
                            out.push(Action::Capture(t.to_string()));
                        }
                        i += 1;
                    }
                    _ => out.push(Action::Unknown(a.to_string())),
                }
            }
            _ if a.starts_with("--capture=") => {
                let t = &a["--capture=".len()..];
                if !t.trim().is_empty() {
                    out.push(Action::Capture(t.to_string()));
                }
            }
            _ if a.starts_with("shizumu:") => out.push(parse_link(a)),
            _ if a.starts_with("--") => out.push(Action::Unknown(a.to_string())),
            _ if a.starts_with("file://") => out.push(Action::File(percent_decode(&a["file://".len()..]))),
            _ => out.push(Action::File(a.to_string())),
        }
        i += 1;
    }
    if out.is_empty() {
        out.push(Action::Show);
    }
    out
}

/// One shizumu:// link. `shizumu:today` (no slashes) is accepted too: some
/// launchers drop them.
pub fn parse_link(link: &str) -> Action {
    let rest = link
        .strip_prefix("shizumu://")
        .or_else(|| link.strip_prefix("shizumu:"))
        .unwrap_or("");
    let (path, query) = match rest.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (rest, None),
    };
    let path = path.trim_end_matches('/');
    let mut parts = path.splitn(2, '/');
    let head = parts.next().unwrap_or("");
    let tail = parts.next().map(percent_decode).filter(|s| !s.is_empty());
    match (head, tail) {
        ("today", None) => Action::Today,
        ("new", None) => Action::NewPage,
        ("page", Some(id)) if valid_id(&id) => Action::Page(id),
        ("pin", Some(id)) if valid_id(&id) => Action::Pin(id),
        ("capture", None) => match query.and_then(|q| query_value(q, "text")) {
            Some(t) if !t.trim().is_empty() => Action::Capture(t),
            _ => Action::Unknown(link.to_string()),
        },
        _ => Action::Unknown(link.to_string()),
    }
}

/// Ids are uuids or similar: letters, digits, dashes, underscores. Anything
/// else in a link from the outside world is refused rather than passed on.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn query_value(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (k == key).then(|| percent_decode(&v.replace('+', " ")))
    })
}

/// Minimal %XX decoding, enough for links and file:// paths. Invalid
/// escapes are kept as written; the result is lossily made UTF-8.
pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Whether a launch's actions start the app in the tray (start at login).
pub fn starts_hidden(actions: &[Action]) -> bool {
    actions.iter().any(|a| matches!(a, Action::Hidden))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_arguments_brings_the_window_forward() {
        // A second launch from the menu: the running copy comes forward
        // rather than a second app opening the same database.
        let none: [&str; 0] = [];
        assert_eq!(parse_args(&none), vec![Action::Show]);
    }

    #[test]
    fn the_flags() {
        assert_eq!(parse_args(&["--toggle"]), vec![Action::Toggle]);
        assert_eq!(parse_args(&["--new-page"]), vec![Action::NewPage]);
        assert_eq!(parse_args(&["--hidden"]), vec![Action::Hidden]);
        assert_eq!(parse_args(&["--capture", "buy stamps"]), vec![Action::Capture("buy stamps".into())]);
        assert_eq!(parse_args(&["--capture=buy stamps"]), vec![Action::Capture("buy stamps".into())]);
    }

    #[test]
    fn dbus_activation_flag_means_nothing_here() {
        assert_eq!(parse_args(&["--dbus-service"]), vec![Action::Show]);
    }

    #[test]
    fn capture_with_nothing_to_capture_is_unknown_not_an_empty_line() {
        assert_eq!(parse_args(&["--capture"]), vec![Action::Unknown("--capture".into())]);
        assert_eq!(parse_args(&["--capture", "--toggle"]), vec![Action::Unknown("--capture".into()), Action::Toggle]);
        // Whitespace only: nothing to add to the page, so the launch is
        // a plain one and brings the window forward.
        assert_eq!(parse_args(&["--capture", "   "]), vec![Action::Show]);
    }

    #[test]
    fn an_unknown_flag_is_said_not_guessed() {
        assert_eq!(parse_args(&["--frobnicate"]), vec![Action::Unknown("--frobnicate".into())]);
    }

    #[test]
    fn a_launch_with_an_unknown_action_is_refused_in_its_own_terminal() {
        // Claim 148. The running copy hears a second launch's arguments in
        // its own process, so a note printed there reached its log, not the
        // terminal the writer typed into, and the launch exited 0 (smoke
        // test, 2026-11-14). The launch refuses itself first.
        let msg = refusal(&parse_args(&["--frobnicate"])).expect("refused");
        assert!(msg.starts_with("shizumu: not understood: --frobnicate\n"));
        assert!(msg.ends_with(USAGE));
        // One unknown among good ones still refuses the whole launch: it
        // changes nothing rather than half of what was asked.
        assert!(refusal(&parse_args(&["--toggle", "--capture"])).is_some());
        assert_eq!(refusal(&parse_args(&["--toggle"])), None);
        assert_eq!(refusal(&parse_args(&["--capture", "buy stamps"])), None);
        let none: [&str; 0] = [];
        assert_eq!(refusal(&parse_args(&none)), None);
    }

    #[test]
    fn links() {
        assert_eq!(parse_link("shizumu://today"), Action::Today);
        assert_eq!(parse_link("shizumu://today/"), Action::Today);
        assert_eq!(parse_link("shizumu:today"), Action::Today);
        assert_eq!(parse_link("shizumu://new"), Action::NewPage);
        assert_eq!(parse_link("shizumu://page/3f2a-9c"), Action::Page("3f2a-9c".into()));
        assert_eq!(parse_link("shizumu://pin/abc_123"), Action::Pin("abc_123".into()));
        assert_eq!(parse_link("shizumu://capture?text=call%20mum"), Action::Capture("call mum".into()));
        assert_eq!(parse_link("shizumu://capture?text=call+mum"), Action::Capture("call mum".into()));
    }

    #[test]
    fn a_link_with_a_strange_id_is_refused() {
        // A link comes from anywhere on the system; an id that is not an id
        // never reaches a database lookup.
        assert!(matches!(parse_link("shizumu://page/../../etc"), Action::Unknown(_)));
        assert!(matches!(parse_link("shizumu://page/"), Action::Unknown(_)));
        assert!(matches!(parse_link("shizumu://page/a%27b"), Action::Unknown(_)));
        assert!(matches!(parse_link("shizumu://somewhere"), Action::Unknown(_)));
        assert!(matches!(parse_link("shizumu://capture"), Action::Unknown(_)));
    }

    #[test]
    fn links_arrive_as_arguments_too() {
        // Linux and Windows hand a clicked link to a second launch.
        assert_eq!(parse_args(&["shizumu://pin/p1"]), vec![Action::Pin("p1".into())]);
    }

    #[test]
    fn a_file_argument_is_a_file() {
        assert_eq!(parse_args(&["/home/a/notes.md"]), vec![Action::File("/home/a/notes.md".into())]);
        assert_eq!(parse_args(&["file:///home/a/my%20notes.md"]), vec![Action::File("/home/a/my notes.md".into())]);
    }

    #[test]
    fn hidden_is_found_among_others() {
        assert!(starts_hidden(&parse_args(&["--hidden"])));
        assert!(!starts_hidden(&parse_args(&["--toggle"])));
    }

    #[test]
    fn percent_decoding_keeps_a_broken_escape() {
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("%e2%80%94"), "—");
    }
}
