# Glass Widget

A desktop widget for Windows 11 with a liquid-glass look. It shows the time and weather, and clicking it opens a calendar overview.

- **Compact:** a large clock and the date, current weather, the next 6 hours, and your next event.
- **Expanded (click):** today's agenda, the month with dots on days that have events, a 5-day forecast, and sunrise/sunset. To collapse it, click the button in the corner or press `Esc`.
- **Real acrylic blur:** this uses Windows' own acrylic effect, so the wallpaper behind the widget is blurred, not faked.
- **Stays on the desktop:** the widget sits at the bottom of the window stack and doesn't show in the taskbar or Alt-Tab. Fences quick-hide only hides icons and fences, so the widget stays visible.
- **Drag to move:** it remembers where you put it. On first launch it goes to the top-right of your second monitor.
- **Tray icon:**
  - Left-click the tray icon to show or hide the widget. Closing the widget from the taskbar or with Alt+F4 only hides it, so the tray icon always brings it back.
  - Right-click it for Lock position, Start with Windows, Edit settings, Reload and Quit.

Built with Tauri 2: Rust plus WebView2, about 10 MB, and it uses little CPU when idle. Weather comes from [Open-Meteo](https://open-meteo.com) and needs no API key. The calendar reads secret iCal (ICS) feeds.

## Install

1. Download `Glass Widget_x.y.z_x64-setup.exe` from the latest **Release**, or from the newest **Actions → build-windows** run, under Artifacts.
2. Run it. Windows SmartScreen may warn you because the installer is unsigned. Click **More info → Run anyway**.
3. The widget appears on your second monitor. Right-click the tray icon (it's a clock) and click **Start with Windows**.

## Settings

To open Settings, right-click the tray icon and choose **Settings…**, or click the gear in the expanded view. Everything saves as you change it, and the widget updates live.

- **Appearance**
  - Glass color: presets, or Custom with a color picker and an optional gradient.
  - Opacity and shine.
  - Material: Acrylic, Blur or Mica.
  - **Stay glassy when not focused** (on by default). Windows 11 normally swaps acrylic for flat gray when you click away; this uses the older acrylic style that doesn't.
  - Glow border: None, Solid, Breathe, Comet, Duo spin or Rainbow, with color(s), speed and thickness.
- **Calendars:** add, edit, test and toggle calendars. Each provider (Google, Outlook, iCloud, other) has step-by-step instructions built in.
- **Widgets:** optional tiles (nutrition, plants, language practice, events, activity) that read from your own Supabase project, plus the connection token. See [Personal config](#personal-config).
- **Weather & Clock**
  - City search.
  - °F/°C and 12- or 24-hour time.
  - World clocks, each toggleable.
- **About:** start with Windows, and a link to the settings file.

The settings are still stored in `%APPDATA%\me.gabrielis.glasswidget\config.json`.

## Storage dashboard

Right-click the tray icon → **Storage…**, or turn on the **Storage** tile and click it.

- **Drives:** every drive letter, mapped NAS shares included, split by what's on it (movies, TV, games, code, build junk, photos, apps, Windows…). Add your own categories with `rules`, including a **Private** category for a folder you'd rather not have labelled.
- **Used space over time:** sampled every 20 minutes and saved when something moves by 1 GB or more, so the lines build up from the day you install this version. Big jumps and cleanups get called out.
- **What landed when:** a monthly stacked chart of everything on disk by the date it arrived (file creation time). Download sprees and big game installs from the past show up on the very first scan.
- **Get space back:** re-encode candidates (plus any queued jobs in an optional `encodeDir`), folders marked as junk (`_junk…`, `_reencode originals`, `_quarantine`), `node_modules`/`target`/`.venv`, likely duplicates, old installers in Downloads, and the Recycle Bin. "Show" opens each one in Explorer; nothing is deleted automatically.
- **Network drives:** how much your mapped network drives hold, which local drive can take it, and a copy command.

A full scan runs once a day on a low-priority thread (about as gentle on the disks as Windows Search), or press **Scan now**. It never follows junctions, skips cloud-only placeholder files, and skips `Windows` and other system folders (their space shows as "Windows & unscanned"). Data lives in `%APPDATA%\me.gabrielis.glasswidget\storage\`.

Optional settings in `config.json` under `"storage"`: `autoScan`, `gamesDrive` (default `S`), `roots` (empty = all drives), `exclude` (path prefixes), `rules` (`[{ "contains": "\\work\\", "category": "docs" }, { "contains": "\\private\\", "category": "private" }]`), `encodeDir`.

## Home workout tile

Shows today's session from a simple weekly split (Mon push, Tue pull, Wed core + mobility, Thu legs, Fri shoulders + arms, Sat long walk or ride, Sun rest + yoga) using basic home gear, with **Log it** to record a Home workout. Turn it on in Settings › Widgets.

## Calendar navigation

In the expanded view:
- **Days:** use ‹ › next to the day title, the ← → keys, or click any day in the month grid.
- **Months:** use ‹ › next to the month name.
- **Back to the present:** click **Today** or **This month**.

## Dashboard tiles (2b)

The tiles read one read-only Supabase RPC, `widget_snapshot(token, today)`, from your own Supabase project. Access is gated by a token whose SHA-256 hash lives in `widget_tokens`.

| tile | source | shows |
| --- | --- | --- |
| Home Cut | `cut_meals`, `cut_settings`, `cut_workouts` | calories left, P/C/F against targets, today's workout. One-tap **Gym / Home / Yoga / Walk** logs to `cut_workouts` through `widget_log_workout` |
| Plants | `plant_status` view | how many plants are due for a check (and which), and what's next |
| Slava | `widget_feed['slava']` | next step, whether you practiced today, last activity, streak, words due |
| nofo | `widget_feed['nofo']` | the next few events from nofo |

Slava and nofo summaries come from `widget_feed`, which anything you like can fill (a scheduled job, a script).

Clicking a tile opens the full page.

## Personal config

Nothing personal is committed. Values that point at your own stuff go in a git-ignored `.env.local` next to `package.json` and are baked in at build time (copy `.env.example`):

| variable | what |
| --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_KEY` | your Supabase project URL and publishable key, for the tiles |
| `VITE_TILE_LINKS` | JSON map of the page each tile opens, e.g. `{"plants":"https://…"}` |
| `VITE_STORAGE_RULES` | JSON list of extra storage rules, e.g. a private folder |
| `VITE_ENCODE_DIR` | folder of queued re-encode jobs to show on the storage dashboard |

All of these can also be set in Settings or `config.json`; the build-time values are only defaults.

## Develop

Requires Node 22, stable Rust, and the Visual Studio C++ build tools on Windows.

PowerShell:
```powershell
npm install
npm run tauri dev
```

Build an installer, also in PowerShell:
```powershell
npm run tauri build
```

CI (`.github/workflows/build.yml`) builds the installer on every push. Pushing a `v*` tag publishes a Release.

## Known limits

- **Show desktop:** Win+D (Show desktop) may hide the widget along with other windows. If so, left-click the tray icon to bring it back.
- **Corners:** these use the standard Windows 11 rounding (about 8 px).
- **Stay glassy when not focused:** this uses the legacy acrylic accent, which on some GPUs can lag slightly while you drag the widget. If it does, switch the material to Blur.

## License

AGPL-3.0-or-later (see LICENSE): you can use, change and share it, but any copy or modified version, including one run as a service, has to stay open source under the same license.
