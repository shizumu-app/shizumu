// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  // Before anything reads GDK_BACKEND: on a Linux phone session the deb and
  // rpm launcher's x11 is lifted (gdk_backend.rs says why).
  #[cfg(target_os = "linux")]
  shizumu_lib::gdk_backend::lift_forced_x11_on_phone();

  // Work around WebKitGTK EGL crash on some GPU drivers (NVIDIA, AppImage)
  #[cfg(target_os = "linux")]
  if std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").is_err() {
    std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
  }

  // The same renderer's other failure on Nvidia: a blank window (github 12).
  #[cfg(target_os = "linux")]
  shizumu_lib::webkit_env::disable_dmabuf_on_nvidia();

  shizumu_lib::run();
}
