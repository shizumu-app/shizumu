//! What WebKitGTK is told about the graphics driver before it starts.
//!
//! With Nvidia's own driver, WebKit's DMABUF renderer can fail to make its
//! buffers ("Failed to create GBM buffer of size 1200x820: Invalid
//! argument") and the window opens blank: github issue 12, Linux Mint, X11,
//! GTX 1650, flathub 1.0.1. The app is running behind it and nothing on
//! screen says so. `WEBKIT_DISABLE_DMABUF_RENDERER=1` draws the window.
//!
//! Only on Nvidia: turned off, WebKit loses the faster path, and blur stops
//! drawing. Every other driver keeps it.
//!
//! The driver is recognised by `/proc/driver/nvidia/version`, which its
//! kernel module makes and which a flatpak's sandbox can read. nouveau does
//! not make it. A laptop with both an Intel and an Nvidia card has it too,
//! whichever draws the window; it is taken for Nvidia, because a slower
//! window is better than a blank one.

use std::path::Path;

pub const DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
const NVIDIA_DRIVER: &str = "/proc/driver/nvidia/version";

/// Should the DMABUF renderer be turned off. A value the user set, whatever
/// it is, is their choice and stays.
pub fn should_disable_dmabuf(already_set: bool, nvidia_driver: bool) -> bool {
    !already_set && nvidia_driver
}

/// Called first in main: before any thread exists, and before WebKit's own
/// processes start, which inherit the variable.
#[cfg(target_os = "linux")]
pub fn disable_dmabuf_on_nvidia() {
    if should_disable_dmabuf(std::env::var_os(DMABUF).is_some(), Path::new(NVIDIA_DRIVER).exists()) {
        std::env::set_var(DMABUF, "1");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_nvidia_driver_turns_the_renderer_off() {
        assert!(should_disable_dmabuf(false, true));
    }

    #[test]
    fn every_other_driver_keeps_it() {
        // the fast path works there, and blur needs it
        assert!(!should_disable_dmabuf(false, false));
    }

    #[test]
    fn a_value_the_user_set_stays() {
        // `WEBKIT_DISABLE_DMABUF_RENDERER=0 shizumu` is how someone on a
        // fixed driver gets the renderer back
        assert!(!should_disable_dmabuf(true, true));
        assert!(!should_disable_dmabuf(true, false));
    }

    #[test]
    fn main_asks_before_the_app_starts() {
        // WebKit reads the variable once, when its processes start: set any
        // later it does nothing, and the window is blank again.
        let main = include_str!("main.rs");
        let asked = main.find("webkit_env::disable_dmabuf_on_nvidia()").expect("main never asks");
        let runs = main.find("shizumu_lib::run()").expect("main never runs the app");
        assert!(asked < runs);
    }
}
