use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex, time::Duration};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

mod stats;
mod storage;
mod storage_core;

const COMPACT_W: f64 = 600.0;
const EXPANDED_W: f64 = 1160.0;
const COMPACT_H: f64 = 346.0;
const DEFAULT_CONFIG: &str = include_str!("../default-config.json");

#[derive(Default, Serialize, Deserialize, Clone)]
struct UiState {
    x: Option<i32>,
    y: Option<i32>,
    locked: bool,
    #[serde(default)]
    stats_x: Option<i32>,
    #[serde(default)]
    stats_y: Option<i32>,
}

struct AppState {
    ui: Mutex<UiState>,
    expanded: Mutex<bool>,
}

fn config_dir(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_config_dir().expect("no config dir");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn config_path(app: &AppHandle) -> PathBuf {
    let p = config_dir(app).join("config.json");
    if !p.exists() {
        let _ = fs::write(&p, DEFAULT_CONFIG);
    }
    p
}

fn read_config(app: &AppHandle) -> serde_json::Value {
    fs::read_to_string(config_path(app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::from_str(DEFAULT_CONFIG).unwrap())
}

fn ui_path(app: &AppHandle) -> PathBuf {
    config_dir(app).join("ui-state.json")
}

fn load_ui(app: &AppHandle) -> UiState {
    fs::read_to_string(ui_path(app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_ui(app: &AppHandle, ui: &UiState) {
    if let Ok(s) = serde_json::to_string_pretty(ui) {
        let _ = fs::write(ui_path(app), s);
    }
}

// ---------- commands ----------

#[tauri::command]
fn get_config(app: AppHandle) -> Result<serde_json::Value, String> {
    let s = fs::read_to_string(config_path(&app)).map_err(|e| e.to_string())?;
    serde_json::from_str(&s).map_err(|e| format!("config.json is not valid JSON: {e}"))
}

#[tauri::command]
async fn fetch_text(url: String) -> Result<String, String> {
    let url = if let Some(rest) = url.strip_prefix("webcal://") {
        format!("https://{rest}")
    } else {
        url
    };
    if !url.starts_with("https://") {
        return Err("only https:// URLs are allowed".into());
    }
    let client = reqwest::Client::builder()
        .user_agent("glass-widget/0.1")
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.text().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn post_json(url: String, apikey: String, body: String) -> Result<String, String> {
    if !url.starts_with("https://") {
        return Err("only https:// URLs are allowed".into());
    }
    let client = reqwest::Client::builder()
        .user_agent("glass-widget/0.2")
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(&url)
        .header("apikey", &apikey)
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        let msg = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|v| v["message"].as_str().map(String::from))
            .unwrap_or(text);
        return Err(format!("HTTP {}: {}", status.as_u16(), msg));
    }
    Ok(text)
}

#[tauri::command]
fn save_config(app: AppHandle, config: serde_json::Value) -> Result<(), String> {
    let s = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    let path = config_path(&app);
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, s).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    if let Some(w) = app.get_webview_window("main") {
        apply_material(&w, &config);
    }
    if let Some(w) = app.get_webview_window("stats") {
        apply_material(&w, &config);
    }
    let want_stats = config["stats"]["enabled"].as_bool().unwrap_or(false);
    let a2 = app.clone();
    tauri::async_runtime::spawn(async move { let _ = set_stats_visible(&a2, want_stats); });
    register_shortcuts(&app, &config);
    let _ = app.emit("config-changed", ());
    Ok(())
}

/// Global size hotkeys (default Ctrl+Alt+1/2/3 → small / medium / large).
fn register_shortcuts(app: &AppHandle, cfg: &serde_json::Value) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let sc = &cfg["shortcuts"];
    if !sc["enabled"].as_bool().unwrap_or(true) {
        return;
    }
    // Widget: Small -> Medium -> Large -> Hidden -> Small. The widget page owns its
    // size, so it advances the cycle (and hides itself after Large).
    let widget = sc["widget"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or("ctrl+alt+1").to_string();
    let _ = gs.on_shortcut(widget.as_str(), move |app, _shortcut, event| {
        if event.state != ShortcutState::Pressed { return; }
        if let Some(w) = app.get_webview_window("main") {
            if w.is_visible().unwrap_or(false) {
                let _ = app.emit_to("main", "cycle-size", ());
            } else {
                show_panel(&w);
            }
        }
    });
    // PC stats: Small -> Wide -> Hidden -> Small.
    let stats = sc["stats"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or("ctrl+alt+2").to_string();
    let _ = gs.on_shortcut(stats.as_str(), move |app, _shortcut, event| {
        if event.state != ShortcutState::Pressed { return; }
        match app.get_webview_window("stats") {
            Some(w) if w.is_visible().unwrap_or(false) => { let _ = app.emit_to("stats", "stats-cycle", ()); }
            Some(w) => show_panel(&w),
            None => {
                // Building a window must happen off the main thread (see open_settings).
                let app = app.clone();
                tauri::async_runtime::spawn(async move { let _ = set_stats_visible(&app, true); });
            }
        }
    });
}

// Must be async: building a window inside a synchronous command deadlocks on Windows
// (the command runs on the main thread, which the new WebView2 also needs).
#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    show_settings(&app).map_err(|e| e.to_string())
}

/// Open settings from places that run on the main thread (tray menu, second launch).
fn open_settings_later(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = show_settings(&app);
    });
}

#[tauri::command]
fn open_config_folder(app: AppHandle) -> Result<(), String> {
    let dir = config_dir(&app);
    #[cfg(windows)]
    let cmd = std::process::Command::new("explorer.exe").arg(dir).spawn();
    #[cfg(not(windows))]
    let cmd = std::process::Command::new("xdg-open").arg(dir).spawn();
    cmd.map(|_| ()).map_err(|e| e.to_string())
}

fn show_settings(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    let w = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Glass Widget Settings")
        .inner_size(940.0, 680.0)
        .min_inner_size(820.0, 560.0)
        .decorations(false)
        // Opaque on purpose: a transparent WebView2 window over a Mica backdrop
        // repaints the whole window on every hover change and flickers badly.
        .transparent(false)
        .background_color(tauri::window::Color(18, 19, 32, 255))
        .shadow(true)
        .center()
        .visible(false)
        .build()?;
    round_settings_corners(&w);
    w.show()?;
    w.set_focus()?;
    Ok(())
}

#[cfg(windows)]
fn round_settings_corners(w: &WebviewWindow) {
    round_corners(w);
}
#[cfg(not(windows))]
fn round_settings_corners(_w: &WebviewWindow) {}

#[tauri::command]
fn system_stats(state: State<stats::StatsState>) -> serde_json::Value {
    state.lock().unwrap().snapshot()
}

#[tauri::command]
async fn system_events(hours: Option<u32>) -> serde_json::Value {
    let h = hours.unwrap_or(24).clamp(1, 168);
    tauri::async_runtime::spawn_blocking(move || stats::recent_events(h)).await.unwrap_or(serde_json::Value::Null)
}

#[tauri::command]
fn open_event_viewer() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("cmd").args(["/C", "start", "", "eventvwr.msc"]).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

#[tauri::command]
fn stats_fit(window: WebviewWindow, height: f64, width: Option<f64>) -> Result<(), String> {
    // The panel scales its content to the window width, so the frontend sends
    // the width it wants (mode × zoom) and the height its content needs.
    let w = width.unwrap_or(STATS_W).clamp(240.0, 4000.0);
    window.set_size(LogicalSize::new(w, height.clamp(100.0, 2000.0))).map_err(|e| e.to_string())
}

#[tauri::command]
async fn toggle_stats(app: AppHandle, show: bool) -> Result<(), String> {
    set_stats_visible(&app, show).map_err(|e| e.to_string())
}

const STATS_W: f64 = 360.0;

fn set_stats_visible(app: &AppHandle, show: bool) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("stats") {
        // destroy(), not close(): close() is intercepted and only hides the panel.
        if show { show_panel(&w); } else { w.destroy()?; }
        return Ok(());
    }
    if !show {
        return Ok(());
    }
    let cfg = read_config(app);
    let w = WebviewWindowBuilder::new(app, "stats", WebviewUrl::App("stats.html".into()))
        .title("Glass Widget — PC stats")
        .inner_size(STATS_W, 420.0)
        .decorations(false)
        .transparent(true)
        // Resizable so dragging an edge zooms the panel (see stats.js).
        .resizable(true)
        .skip_taskbar(true)
        .always_on_bottom(true)
        .focused(false)
        .shadow(true)
        .visible(false)
        .build()?;
    apply_material(&w, &cfg);
    let st = app.state::<AppState>();
    let ui = st.ui.lock().unwrap().clone();
    if let (Some(x), Some(y)) = (ui.stats_x, ui.stats_y) {
        let _ = w.set_position(PhysicalPosition::new(x, y));
    } else if let Some(main) = app.get_webview_window("main") {
        if let (Ok(p), Ok(sz)) = (main.outer_position(), main.outer_size()) {
            let _ = w.set_position(PhysicalPosition::new(p.x, p.y + sz.height as i32 + 16));
        }
    }
    let h = app.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::Moved(pos) = e {
            let st = h.state::<AppState>();
            let mut ui = st.ui.lock().unwrap();
            ui.stats_x = Some(pos.x);
            ui.stats_y = Some(pos.y);
            save_ui(&h, &ui);
        }
    });
    keep_alive_on_close(&w);
    show_panel(&w);
    Ok(())
}

#[tauri::command]
fn start_drag(window: WebviewWindow, state: State<AppState>) -> Result<(), String> {
    if state.ui.lock().unwrap().locked {
        return Ok(());
    }
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_layout(window: WebviewWindow, state: State<AppState>, expanded: bool, height: f64) -> Result<(), String> {
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let width = if expanded { EXPANDED_W } else { COMPACT_W };
    let height = height.clamp(200.0, 1400.0);
    let was_expanded = *state.expanded.lock().unwrap();
    *state.expanded.lock().unwrap() = expanded;
    window
        .set_size(LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    if expanded {
        let pos = window.outer_position().map_err(|e| e.to_string())?;
        let (w, h) = ((width * scale) as i32, (height * scale) as i32);
        let (mut x, mut y) = (pos.x, pos.y);
        if let Ok(Some(m)) = window.current_monitor() {
            let (mx, my) = (m.position().x, m.position().y);
            let (mw, mh) = (m.size().width as i32, m.size().height as i32);
            if x + w > mx + mw {
                x = (mx + mw - w).max(mx);
            }
            if y + h > my + mh {
                y = (my + mh - h).max(my);
            }
        }
        if (x, y) != (pos.x, pos.y) {
            window
                .set_position(PhysicalPosition::new(x, y))
                .map_err(|e| e.to_string())?;
        }
    } else if was_expanded {
        let ui = state.ui.lock().unwrap().clone();
        if let (Some(x), Some(y)) = (ui.x, ui.y) {
            window
                .set_position(PhysicalPosition::new(x, y))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn open_config(app: AppHandle) -> Result<(), String> {
    open_in_editor(&config_path(&app))
}

fn open_in_editor(path: &PathBuf) -> Result<(), String> {
    #[cfg(windows)]
    let cmd = std::process::Command::new("notepad.exe").arg(path).spawn();
    #[cfg(not(windows))]
    let cmd = std::process::Command::new("xdg-open").arg(path).spawn();
    cmd.map(|_| ()).map_err(|e| e.to_string())
}


// ---------- storage dashboard ----------

#[tauri::command]
async fn storage_overview(app: AppHandle, st: State<'_, storage::StorageState>) -> Result<serde_json::Value, String> {
    let st = st.inner().clone();
    let cfg = read_config(&app);
    tauri::async_runtime::spawn_blocking(move || storage::overview(&st, &cfg)).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn storage_scan(app: AppHandle, st: State<'_, storage::StorageState>) -> bool {
    storage::start_scan(st.inner(), read_config(&app))
}

#[tauri::command]
fn storage_cancel(st: State<'_, storage::StorageState>) {
    st.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
fn storage_status(st: State<'_, storage::StorageState>) -> storage::ScanStatus {
    st.status.lock().unwrap().clone()
}

/// Show a file or folder in Explorer (file: selected in its folder).
#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("That path doesn't exist anymore.".into());
    }
    #[cfg(windows)]
    {
        let mut c = std::process::Command::new("explorer.exe");
        if p.is_dir() { c.arg(&p); } else { c.arg(format!("/select,{}", p.display())); }
        c.spawn().map(|_| ()).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open").arg(&p).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

#[tauri::command]
async fn open_storage(app: AppHandle) -> Result<(), String> {
    show_storage(&app).map_err(|e| e.to_string())
}

fn open_storage_later(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = show_storage(&app);
    });
}

fn show_storage(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("storage") {
        let _ = w.unminimize();
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    let w = WebviewWindowBuilder::new(app, "storage", WebviewUrl::App("storage.html".into()))
        .title("Storage")
        .inner_size(1280.0, 860.0)
        .min_inner_size(980.0, 640.0)
        .decorations(false)
        // Opaque for the same reason as Settings (a transparent WebView2 over a
        // backdrop repaints everything on hover).
        .transparent(false)
        .background_color(tauri::window::Color(14, 15, 26, 255))
        .shadow(true)
        .center()
        .visible(false)
        .build()?;
    round_settings_corners(&w);
    w.show()?;
    w.set_focus()?;
    Ok(())
}

// ---------- window chrome ----------

fn apply_material(window: &WebviewWindow, cfg: &serde_json::Value) {
    let ap = &cfg["appearance"];
    let material = ap["material"]
        .as_str()
        .or(cfg["material"].as_str())
        .unwrap_or("acrylic")
        .to_string();
    let tint_src = if ap["acrylic"].is_array() { &ap["acrylic"] } else { &cfg["acrylicTint"] };
    let tint = tint_src
        .as_array()
        .filter(|a| a.len() == 4)
        .map(|a| {
            let c = |i: usize| a[i].as_u64().unwrap_or(0).min(255) as u8;
            (c(0), c(1), c(2), c(3))
        })
        .unwrap_or((16, 20, 40, 70));

    let always = ap["alwaysGlass"].as_bool().unwrap_or(true);

    #[cfg(windows)]
    {
        use window_vibrancy::{apply_acrylic, apply_blur, apply_mica, clear_acrylic, clear_blur, clear_mica};
        // Reset whatever was applied before so switching materials is clean.
        let _ = clear_mica(window);
        let _ = clear_acrylic(window);
        let _ = clear_blur(window);
        set_accent(window, 0, (0, 0, 0, 0));
        let _ = match material.as_str() {
            "mica" => apply_mica(window, Some(true)).map_err(|e| e.to_string()),
            "blur" => apply_blur(window, Some(tint)).map_err(|e| e.to_string()),
            "none" => Ok(()),
            // Accent-policy acrylic stays glassy when the window loses focus;
            // the Windows 11 system backdrop turns into a flat gray fill instead.
            _ if always => {
                set_accent(window, 4, tint);
                Ok(())
            }
            _ => apply_acrylic(window, Some(tint)).map_err(|e| e.to_string()),
        };
        round_corners(window);
    }
    #[cfg(not(windows))]
    {
        let _ = (material, tint, window, always);
    }
}

/// SetWindowCompositionAttribute(WCA_ACCENT_POLICY). state 4 = acrylic blur-behind, 3 = blur, 0 = off.
#[cfg(windows)]
fn set_accent(window: &WebviewWindow, state: u32, (r, g, b, a): (u8, u8, u8, u8)) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::core::{s, w};
    use windows::Win32::Foundation::{BOOL, HWND};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }
    #[repr(C)]
    struct WinCompAttrData {
        attrib: u32,
        pv_data: *mut core::ffi::c_void,
        cb_data: usize,
    }
    type SetWca = unsafe extern "system" fn(HWND, *mut WinCompAttrData) -> BOOL;

    let Ok(handle) = window.window_handle() else { return };
    let RawWindowHandle::Win32(h) = handle.as_raw() else { return };
    let hwnd = HWND(h.hwnd.get() as *mut core::ffi::c_void);
    unsafe {
        let Ok(user32) = LoadLibraryW(w!("user32.dll")) else { return };
        let Some(proc) = GetProcAddress(user32, s!("SetWindowCompositionAttribute")) else { return };
        let f: SetWca = std::mem::transmute(proc);
        let mut policy = AccentPolicy {
            accent_state: state,
            accent_flags: 2,
            gradient_color: ((a as u32) << 24) | ((b as u32) << 16) | ((g as u32) << 8) | (r as u32),
            animation_id: 0,
        };
        let mut data = WinCompAttrData {
            attrib: 19,
            pv_data: &mut policy as *mut _ as *mut core::ffi::c_void,
            cb_data: std::mem::size_of::<AccentPolicy>(),
        };
        let _ = f(hwnd, &mut data);
    }
}

#[cfg(windows)]
fn round_corners(window: &WebviewWindow) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    if let Ok(handle) = window.window_handle() {
        if let RawWindowHandle::Win32(h) = handle.as_raw() {
            let hwnd = HWND(h.hwnd.get() as *mut core::ffi::c_void);
            let pref = DWMWCP_ROUND;
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &pref as *const _ as *const core::ffi::c_void,
                    std::mem::size_of_val(&pref) as u32,
                );
            }
        }
    }
}

/// First launch: top-right of a secondary monitor if there is one.
fn default_position(window: &WebviewWindow) -> Option<(i32, i32)> {
    let monitors = window.available_monitors().ok()?;
    let primary = window.primary_monitor().ok().flatten();
    let pick = monitors
        .iter()
        .find(|m| primary.as_ref().map(|p| p.position() != m.position()).unwrap_or(false))
        .or_else(|| monitors.first())?;
    let scale = pick.scale_factor();
    let w = (COMPACT_W * scale) as i32;
    let margin = (60.0 * scale) as i32;
    Some((
        pick.position().x + pick.size().width as i32 - w - margin,
        pick.position().y + margin,
    ))
}

/// Show a desktop panel without giving it a taskbar button. WebView2 windows that are
/// created hidden can pick up a taskbar button on their first show() even with
/// skipTaskbar set, so re-assert it on every show (and once more right after).
fn show_panel(w: &WebviewWindow) {
    let _ = w.set_skip_taskbar(true);
    let _ = w.show();
    let _ = w.set_skip_taskbar(true);
}

/// Closing a desktop panel (from a stray taskbar button, Alt+F4 or the taskbar's
/// "Close window") hides it instead of destroying it, so the tray icon can always
/// bring it back. Quit from the tray menu still exits for real (app.exit skips this).
fn keep_alive_on_close(w: &WebviewWindow) {
    let w2 = w.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let _ = w2.hide();
        }
    });
}

fn toggle_visible(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            show_panel(&w);
        }
    }
}

// ---------- entry ----------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            open_settings_later(app);
        }))
        .setup(|app| {
            let handle = app.handle().clone();
            let cfg = read_config(&handle);
            register_shortcuts(&handle, &cfg);
            app.manage(std::sync::Mutex::new(stats::Stats::new()));
            let store = storage::Storage::new(&config_dir(&handle));
            app.manage(store.clone());
            let h_cfg = handle.clone();
            storage::spawn_sampler(store, move || read_config(&h_cfg));
            let ui = load_ui(&handle);
            let locked = ui.locked;

            let window = app.get_webview_window("main").expect("main window");
            apply_material(&window, &cfg);

            let start = match (ui.x, ui.y) {
                (Some(x), Some(y)) => Some((x, y)),
                _ => default_position(&window),
            };
            if let Some((x, y)) = start {
                let _ = window.set_position(PhysicalPosition::new(x, y));
            }
            app.manage(AppState {
                ui: Mutex::new(UiState { x: start.map(|s| s.0), y: start.map(|s| s.1), locked, stats_x: ui.stats_x, stats_y: ui.stats_y }),
                expanded: Mutex::new(false),
            });
            let _ = window.set_size(LogicalSize::new(COMPACT_W, COMPACT_H));
            keep_alive_on_close(&window);
            show_panel(&window);
            if cfg["stats"]["enabled"].as_bool().unwrap_or(false) {
                let h3 = handle.clone();
                tauri::async_runtime::spawn(async move { let _ = set_stats_visible(&h3, true); });
            }

            // Remember where the compact widget lives.
            let h2 = handle.clone();
            window.on_window_event(move |e| {
                if let WindowEvent::Moved(pos) = e {
                    let st = h2.state::<AppState>();
                    if *st.expanded.lock().unwrap() {
                        return;
                    }
                    let mut ui = st.ui.lock().unwrap();
                    ui.x = Some(pos.x);
                    ui.y = Some(pos.y);
                    save_ui(&h2, &ui);
                }
            });

            // Tray
            let show = MenuItem::with_id(app, "toggle", "Show / hide", true, None::<&str>)?;
            let lock = CheckMenuItem::with_id(app, "lock", "Lock position", true, locked, None::<&str>)?;
            let auto_on = app.autolaunch().is_enabled().unwrap_or(false);
            let auto = CheckMenuItem::with_id(app, "autostart", "Start with Windows", true, auto_on, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
            let storage_item = MenuItem::with_id(app, "storage", "Storage…", true, None::<&str>)?;
            let stats_on = cfg["stats"]["enabled"].as_bool().unwrap_or(false);
            let stats_item = CheckMenuItem::with_id(app, "stats", "PC stats panel", true, stats_on, None::<&str>)?;
            let reload = MenuItem::with_id(app, "reload", "Reload", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&show, &stats_item, &storage_item, &lock, &auto, &settings, &reload, &sep, &quit])?;

            let lock_item = lock.clone();
            let stats_item2 = stats_item.clone();
            let auto_item = auto.clone();
            TrayIconBuilder::with_id("tray")
                .icon(tray_icon(app))
                .tooltip("Glass Widget")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_visible(tray.app_handle());
                    }
                })
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "toggle" => toggle_visible(app),
                    "lock" => {
                        let st = app.state::<AppState>();
                        let mut ui = st.ui.lock().unwrap();
                        ui.locked = !ui.locked;
                        let _ = lock_item.set_checked(ui.locked);
                        save_ui(app, &ui);
                    }
                    "autostart" => {
                        let al = app.autolaunch();
                        let on = al.is_enabled().unwrap_or(false);
                        let _ = if on { al.disable() } else { al.enable() };
                        let _ = auto_item.set_checked(al.is_enabled().unwrap_or(!on));
                    }
                    "settings" => open_settings_later(app),
                    "storage" => open_storage_later(app),
                    "stats" => {
                        let mut cfg = read_config(app);
                        let on = !cfg["stats"]["enabled"].as_bool().unwrap_or(false);
                        if !cfg["stats"].is_object() { cfg["stats"] = serde_json::json!({}); }
                        cfg["stats"]["enabled"] = serde_json::json!(on);
                        if let Ok(txt) = serde_json::to_string_pretty(&cfg) { let _ = fs::write(config_path(app), txt); }
                        let _ = stats_item2.set_checked(on);
                        let a = app.clone();
                        tauri::async_runtime::spawn(async move { let _ = set_stats_visible(&a, on); });
                        let _ = app.emit("config-changed", ());
                    }
                    "reload" => {
                        if let Some(w) = app.get_webview_window("main") {
                            apply_material(&w, &read_config(app));
                            let _ = w.eval("location.reload()");
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            fetch_text,
            post_json,
            start_drag,
            set_layout,
            open_settings,
            open_config,
            open_config_folder,
            system_stats,
            system_events,
            open_event_viewer,
            stats_fit,
            toggle_stats,
            storage_overview,
            storage_scan,
            storage_cancel,
            storage_status,
            reveal_path,
            open_storage
        ])
        .run(tauri::generate_context!())
        .expect("error while running glass widget");
}

/// Pre-rendered tray icons, one per common Windows scaling level, so the
/// notification area gets a pixel-crisp glyph instead of a downscaled 256px icon.
const TRAY_ICONS: [(u32, &[u8]); 6] = [
    (16, include_bytes!("../icons/tray/tray-16.png")),
    (20, include_bytes!("../icons/tray/tray-20.png")),
    (24, include_bytes!("../icons/tray/tray-24.png")),
    (32, include_bytes!("../icons/tray/tray-32.png")),
    (40, include_bytes!("../icons/tray/tray-40.png")),
    (48, include_bytes!("../icons/tray/tray-48.png")),
];

/// Smallest pre-rendered size that covers 16px at this scale factor.
fn tray_size_for(scale: f64) -> u32 {
    let want = (16.0 * scale).round() as u32;
    TRAY_ICONS
        .iter()
        .map(|(s, _)| *s)
        .find(|s| *s >= want)
        .unwrap_or(48)
}

fn tray_icon(app: &tauri::App) -> tauri::image::Image<'static> {
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let size = tray_size_for(scale);
    let bytes = TRAY_ICONS.iter().find(|(s, _)| *s == size).map(|(_, b)| *b).unwrap();
    match tauri::image::Image::from_bytes(bytes) {
        Ok(img) => img.to_owned(),
        Err(_) => app.default_window_icon().unwrap().clone().to_owned(),
    }
}

#[cfg(test)]
mod tray_tests {
    use super::*;
    #[test]
    fn picks_crisp_size_per_scale() {
        assert_eq!(tray_size_for(1.0), 16);
        assert_eq!(tray_size_for(1.25), 20);
        assert_eq!(tray_size_for(1.5), 24);
        assert_eq!(tray_size_for(1.75), 32);
        assert_eq!(tray_size_for(2.0), 32);
        assert_eq!(tray_size_for(2.5), 40);
        assert_eq!(tray_size_for(4.0), 48);
    }
    #[test]
    fn tray_pngs_decode() {
        for (s, b) in TRAY_ICONS.iter() {
            let img = tauri::image::Image::from_bytes(b).expect("decode");
            assert_eq!(img.width(), *s);
        }
    }
}
