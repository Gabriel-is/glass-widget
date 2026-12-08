//! Storage dashboard backend.
//!
//! Two kinds of data, both kept in `%APPDATA%\me.gabrielis.glasswidget\storage\`:
//! - `drives.jsonl`: total/free per drive letter, sampled every 20 minutes and
//!   appended when something moved by ≥ 1 GB (or every 6 h), so "space over time"
//!   builds up from the day this version is installed.
//! - `scan-latest.json` + `scans.jsonl`: a daily background walk of every drive that
//!   sorts each file into a category (movies, TV, games, code, build junk…)
//!   and buckets it by the month it landed on the disk (its creation time). That
//!   month histogram is what shows *past* download sprees on the very first scan.
//!   Each scan's per-category totals also go to scans.jsonl, so cleanups show up as
//!   drops between scans from then on.
//!
//! The walk runs on a background-priority thread (Windows lowers its disk I/O too),
//! never follows junctions or symlinks, skips cloud-only placeholder files, and skips
//! `Windows`, `System Volume Information` and the like (their space shows up as
//! "Windows & unscanned" = used − scanned).

use crate::storage_core as core;
use serde_json::{json, Map, Value};
use std::{
    cmp::Reverse,
    collections::{BinaryHeap, HashMap},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const GB: f64 = 1_073_741_824.0;
const DUPE_MIN: u64 = 200 * 1024 * 1024;
const REENCODE_MIN: u64 = 300 * 1024 * 1024;
/// Rough share of an H.264 file that an HEVC re-encode saves (a real encoder
/// gets the actual figure with ffprobe; this is only for not-yet-checked files).
const REENCODE_SAVE: f64 = 0.45;

#[derive(Default, Clone, serde::Serialize)]
pub struct ScanStatus {
    pub running: bool,
    pub started: i64,
    pub finished: i64,
    pub files: u64,
    pub bytes: u64,
    pub current: String,
    pub error: Option<String>,
}

pub struct Storage {
    pub dir: PathBuf,
    pub status: Mutex<ScanStatus>,
    pub cancel: AtomicBool,
}
pub type StorageState = Arc<Storage>;

pub fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

impl Storage {
    pub fn new(config_dir: &Path) -> StorageState {
        let dir = config_dir.join("storage");
        let _ = fs::create_dir_all(&dir);
        Arc::new(Storage { dir, status: Mutex::new(ScanStatus::default()), cancel: AtomicBool::new(false) })
    }
    fn drives_log(&self) -> PathBuf {
        self.dir.join("drives.jsonl")
    }
    fn scan_latest(&self) -> PathBuf {
        self.dir.join("scan-latest.json")
    }
    fn scans_log(&self) -> PathBuf {
        self.dir.join("scans.jsonl")
    }
    pub fn last_scan_at(&self) -> i64 {
        fs::read_to_string(self.scan_latest())
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v["at"].as_i64())
            .unwrap_or(0)
    }
}

// ---------- drives ----------

#[derive(Clone, Debug)]
pub struct Drive {
    pub letter: char,
    pub label: String,
    pub kind: &'static str, // "fixed" | "network" | "removable"
    pub total: u64,
    pub free: u64,
}

impl Drive {
    fn to_json(&self) -> Value {
        json!({ "letter": self.letter.to_string(), "label": self.label, "kind": self.kind, "total": self.total, "free": self.free })
    }
}

#[cfg(windows)]
pub fn list_drives() -> Vec<Drive> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};
    let mut out = Vec::new();
    let mask = unsafe { GetLogicalDrives() };
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let root: Vec<u16> = format!("{letter}:\\").encode_utf16().chain(std::iter::once(0)).collect();
        let p = PCWSTR(root.as_ptr());
        // 2 removable, 3 fixed, 4 remote (mapped network drive), 5 CD-ROM, 6 RAM disk
        let kind = match unsafe { GetDriveTypeW(p) } {
            2 => "removable",
            3 => "fixed",
            4 => "network",
            _ => continue,
        };
        let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
        if unsafe { GetDiskFreeSpaceExW(p, Some(&mut avail), Some(&mut total), Some(&mut free)) }.is_err() || total == 0 {
            continue;
        }
        let mut label = [0u16; 261];
        let _ = unsafe { GetVolumeInformationW(p, Some(&mut label), None, None, None, None) };
        let n = label.iter().position(|&c| c == 0).unwrap_or(label.len());
        out.push(Drive { letter, label: String::from_utf16_lossy(&label[..n]), kind, total, free: avail });
    }
    out
}

#[cfg(not(windows))]
pub fn list_drives() -> Vec<Drive> {
    Vec::new()
}

/// Append a sample when any drive moved ≥ 1 GB, the set of drives changed, or 6 h passed.
pub fn sample_drives(st: &Storage) {
    let drives = list_drives();
    if drives.is_empty() {
        return;
    }
    let mut cur = Map::new();
    for d in &drives {
        cur.insert(d.letter.to_string(), json!([d.total, d.free]));
    }
    let last = fs::read_to_string(st.drives_log())
        .ok()
        .and_then(|s| s.lines().rev().find(|l| !l.trim().is_empty()).map(String::from))
        .and_then(|l| serde_json::from_str::<Value>(&l).ok());
    let now = now_secs();
    let write = match &last {
        None => true,
        Some(prev) => {
            let age = now - prev["at"].as_i64().unwrap_or(0);
            let pd = prev["d"].as_object().cloned().unwrap_or_default();
            let changed_set = pd.len() != cur.len() || cur.keys().any(|k| !pd.contains_key(k));
            let moved = cur.iter().any(|(k, v)| {
                let f = v[1].as_u64().unwrap_or(0) as i128;
                let pf = pd.get(k).and_then(|x| x[1].as_u64()).unwrap_or(0) as i128;
                (f - pf).unsigned_abs() >= 1 << 30
            });
            age >= 6 * 3600 || changed_set || moved
        }
    };
    if write {
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(st.drives_log()) {
            let _ = writeln!(f, "{}", json!({ "at": now, "d": cur }));
        }
    }
}

// ---------- scan ----------

pub struct ScanConfig {
    pub roots: Vec<String>,
    pub exclude: Vec<String>,
    pub rules: Vec<core::Rule>,
    pub games_drive: Option<char>,
    pub encode_dir: String,
}

impl ScanConfig {
    pub fn from_config(cfg: &Value) -> ScanConfig {
        let s = &cfg["storage"];
        let strs = |v: &Value| -> Vec<String> {
            v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect()).unwrap_or_default()
        };
        let rules = s["rules"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|r| {
                        let c = r["contains"].as_str()?.trim().to_lowercase().replace('/', "\\");
                        let cat = r["category"].as_str()?.trim().to_string();
                        if c.is_empty() || !core::CATEGORIES.iter().any(|(id, _, _)| *id == cat) {
                            return None;
                        }
                        Some(core::Rule { contains: c, category: cat })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let games_drive = match s["gamesDrive"].as_str() {
            Some(g) => g.trim().chars().next().map(|c| c.to_ascii_lowercase()).filter(|c| c.is_ascii_alphabetic()),
            None => Some('s'),
        };
        ScanConfig {
            roots: strs(&s["roots"]),
            exclude: strs(&s["exclude"]).into_iter().map(|x| x.to_lowercase()).collect(),
            rules,
            games_drive,
            encode_dir: s["encodeDir"].as_str().unwrap_or("").to_string(),
        }
    }
}

struct Junk {
    path: String,
    kind: &'static str,
    reason: &'static str,
    bytes: u64,
    files: u64,
}

#[derive(Default)]
struct Acc {
    files: u64,
    bytes: u64,
    cat_drive: HashMap<(char, String), (u64, u64)>,
    months: HashMap<(String, String), u64>,
    drive_months: HashMap<(char, String), u64>,
    d1: HashMap<String, u64>,
    d2: HashMap<String, u64>,
    largest: BinaryHeap<Reverse<(u64, String, String)>>,
    dupes: HashMap<(u64, String), (u32, String)>,
    junk: Vec<Junk>,
    reencode_cat: HashMap<String, (u64, u64)>,
    reencode_dir: HashMap<String, (u64, u64)>,
    downloads_old: (u64, u64),
    downloads_top: BinaryHeap<Reverse<(u64, String)>>,
}

fn push_top<T: Ord>(heap: &mut BinaryHeap<Reverse<T>>, item: T, cap: usize) {
    heap.push(Reverse(item));
    if heap.len() > cap {
        heap.pop();
    }
}

#[cfg(windows)]
fn background_priority() {
    use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN);
    }
}
#[cfg(not(windows))]
fn background_priority() {}

/// Cloud-only placeholders (OneDrive/iCloud "free up space") report their full size
/// but use none on disk.
#[cfg(windows)]
fn is_placeholder(md: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x40000;
    const RECALL_ON_DATA: u32 = 0x400000;
    md.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA) != 0
}
#[cfg(not(windows))]
fn is_placeholder(_md: &fs::Metadata) -> bool {
    false
}

/// The signed-in user's SID, lower-case (e.g. "s-1-5-21-…"), from `whoami /user`. Cached.
fn current_sid() -> Option<String> {
    static SID: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    SID.get_or_init(|| {
        let mut cmd = std::process::Command::new("whoami");
        cmd.args(["/user", "/fo", "csv", "/nh"]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let out = cmd.output().ok()?;
        let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
        text.split(',').map(|x| x.trim().trim_matches('"').to_string()).find(|x| x.starts_with("s-1-"))
    })
    .clone()
}

fn secs_of(t: std::io::Result<SystemTime>) -> Option<i64> {
    t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64)
}

struct Item {
    path: PathBuf,
    forced: Option<(String, usize)>, // category + index into acc.junk
    in_repo: bool,
}

fn walk_root(st: &Storage, root: &Path, cfg: &ScanConfig, acc: &mut Acc, now: i64) {
    let mut stack = vec![Item { path: root.to_path_buf(), forced: None, in_repo: false }];
    while let Some(item) = stack.pop() {
        if st.cancel.load(Ordering::Relaxed) {
            return;
        }
        let rd = match fs::read_dir(&item.path) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let entries: Vec<fs::DirEntry> = rd.filter_map(|e| e.ok()).collect();
        let in_repo = item.in_repo || entries.iter().any(|e| e.file_name() == ".git");
        let has_cargo = entries.iter().any(|e| e.file_name() == "Cargo.toml");
        for e in entries {
            let ft = match e.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if ft.is_symlink() {
                continue; // junctions and symlinks: never follow (no loops, no double counting)
            }
            let path = e.path();
            let path_s = path.to_string_lossy().to_string();
            let path_l = path_s.to_lowercase();
            let name_l = e.file_name().to_string_lossy().to_lowercase();
            if cfg.exclude.iter().any(|x| path_l.starts_with(x.as_str())) {
                continue;
            }
            if ft.is_dir() {
                if core::skip_dir(&path_l) {
                    continue;
                }
                let mut forced = item.forced.clone();
                // $Recycle.Bin holds one folder per account (by SID). Only the signed-in user's is what
                // "Empty Recycle Bin" clears; others are leftovers from old installs or other accounts.
                let parent_is_bin = item.path.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case("$recycle.bin")).unwrap_or(false);
                if forced.is_none() && parent_is_bin && name_l.starts_with("s-1-") {
                    let mine = current_sid().map(|sid| sid == name_l).unwrap_or(true);
                    let reason = if mine { "Recycle Bin" } else { "Recycle bin left by another or old account" };
                    acc.junk.push(Junk { path: path_s.clone(), kind: "marked", reason, bytes: 0, files: 0 });
                    stack.push(Item { path, forced: Some(("junk".to_string(), acc.junk.len() - 1)), in_repo });
                    continue;
                }
                if forced.is_none() && name_l != "$recycle.bin" {
                    let mk = core::marked_junk_dir(&name_l).map(|r| ("marked", r, "junk")).or_else(|| {
                        core::build_junk_dir(&name_l)
                            .or_else(|| if name_l == "target" && has_cargo { Some("Rust build output (cargo clean)") } else { None })
                            .map(|r| ("build", r, "buildjunk"))
                    });
                    if let Some((kind, reason, cat)) = mk {
                        acc.junk.push(Junk { path: path_s.clone(), kind, reason, bytes: 0, files: 0 });
                        forced = Some((cat.to_string(), acc.junk.len() - 1));
                    }
                }
                stack.push(Item { path, forced, in_repo });
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let md = match e.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            if is_placeholder(&md) {
                continue;
            }
            let size = md.len();
            let created = secs_of(md.created()).or_else(|| secs_of(md.modified())).unwrap_or(now);
            let cat: String = match &item.forced {
                Some((c, idx)) => {
                    let j = &mut acc.junk[*idx];
                    j.bytes += size;
                    j.files += 1;
                    c.clone()
                }
                None => core::classify(&path_l, &name_l, cfg.games_drive, in_repo, &cfg.rules).to_string(),
            };
            let drive = path_s.chars().next().unwrap_or('?').to_ascii_uppercase();
            acc.files += 1;
            acc.bytes += size;
            let cd = acc.cat_drive.entry((drive, cat.clone())).or_insert((0, 0));
            cd.0 += size;
            cd.1 += 1;
            let mk = core::month_key(created);
            *acc.months.entry((cat.clone(), mk.clone())).or_insert(0) += size;
            *acc.drive_months.entry((drive, mk)).or_insert(0) += size;
            let (d1, d2) = core::folder_keys(&path_s);
            if let Some(k) = d1 {
                *acc.d1.entry(k).or_insert(0) += size;
            }
            if let Some(k) = d2 {
                *acc.d2.entry(k).or_insert(0) += size;
            }
            push_top(&mut acc.largest, (size, path_s.clone(), cat.clone()), 60);
            if size >= DUPE_MIN {
                let d = acc.dupes.entry((size, name_l.clone())).or_insert((0, path_s.clone()));
                d.0 += 1;
            }
            let ext = core::ext_of(&name_l);
            if size >= REENCODE_MIN && core::is_video(ext) && matches!(cat.as_str(), "movies" | "tv" | "private" | "video") && !core::name_says_efficient(&name_l) {
                let r = acc.reencode_cat.entry(cat.clone()).or_insert((0, 0));
                r.0 += 1;
                r.1 += size;
                let parent = path.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
                let r = acc.reencode_dir.entry(parent).or_insert((0, 0));
                r.0 += 1;
                r.1 += size;
            }
            if cat == "archives" && path_l.contains("\\downloads\\") && now - created > 30 * 86_400 {
                acc.downloads_old.0 += 1;
                acc.downloads_old.1 += size;
                push_top(&mut acc.downloads_top, (size, path_s.clone()), 15);
            }
            if acc.files % 2000 == 0 {
                let mut s = st.status.lock().unwrap();
                s.files = acc.files;
                s.bytes = acc.bytes;
                s.current = item.path.to_string_lossy().to_string();
            }
        }
    }
}

/// Start a scan on a background thread. Returns false if one is already running.
pub fn start_scan(st: &StorageState, cfg_json: Value) -> bool {
    {
        let mut s = st.status.lock().unwrap();
        if s.running {
            return false;
        }
        *s = ScanStatus { running: true, started: now_secs(), ..Default::default() };
    }
    st.cancel.store(false, Ordering::Relaxed);
    let st = st.clone();
    std::thread::spawn(move || {
        background_priority();
        let res = run_scan(&st, &ScanConfig::from_config(&cfg_json));
        let mut s = st.status.lock().unwrap();
        s.running = false;
        s.finished = now_secs();
        if let Err(e) = res {
            s.error = Some(e);
        }
    });
    true
}

fn run_scan(st: &Storage, cfg: &ScanConfig) -> Result<(), String> {
    let started = now_secs();
    let drives = list_drives();
    let roots: Vec<String> = if cfg.roots.is_empty() {
        drives.iter().filter(|d| d.kind != "removable").map(|d| format!("{}:\\", d.letter)).collect()
    } else {
        cfg.roots.clone()
    };
    let mut acc = Acc::default();
    for r in &roots {
        if st.cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        st.status.lock().unwrap().current = r.clone();
        walk_root(st, Path::new(r), cfg, &mut acc, started);
    }
    if st.cancel.load(Ordering::Relaxed) {
        return Err("cancelled".into());
    }
    let out = build_report(&acc, &drives, started, now_secs());
    let txt = serde_json::to_string(&out).map_err(|e| e.to_string())?;
    let tmp = st.scan_latest().with_extension("json.tmp");
    fs::write(&tmp, txt).map_err(|e| e.to_string())?;
    fs::rename(&tmp, st.scan_latest()).map_err(|e| e.to_string())?;
    // compact line for the long-term trend
    let line = json!({ "at": out["at"], "totals": out["totals"].as_object().map(|m| m.iter().map(|(k, v)| (k.clone(), v["bytes"].clone())).collect::<Map<_, _>>()), "drives": out["drives"].as_array().map(|a| a.iter().map(|d| (d["letter"].as_str().unwrap_or("?").to_string(), d["scanned"].clone())).collect::<Map<_, _>>()) });
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(st.scans_log()) {
        let _ = writeln!(f, "{line}");
    }
    Ok(())
}

fn build_report(acc: &Acc, drives: &[Drive], started: i64, finished: i64) -> Value {
    let cats: Vec<Value> = core::CATEGORIES.iter().map(|(id, label, reclaim)| json!({ "id": id, "label": label, "reclaim": reclaim })).collect();

    // per drive: scanned bytes by category + the unscanned remainder as "system"
    let mut drive_out = Vec::new();
    let mut letters: Vec<char> = drives.iter().map(|d| d.letter).collect();
    for (d, _) in acc.cat_drive.keys() {
        if !letters.contains(d) {
            letters.push(*d);
        }
    }
    let mut totals: HashMap<String, (u64, u64)> = HashMap::new();
    for ((_, c), (b, n)) in &acc.cat_drive {
        let t = totals.entry(c.clone()).or_insert((0, 0));
        t.0 += b;
        t.1 += n;
    }
    // Mapped shares of one NAS disk report the same volume: only one gets the remainder.
    let mut seen_vols: Vec<(u64, u64)> = Vec::new();
    for l in letters {
        let mut cats_m = Map::new();
        let mut scanned = 0u64;
        for ((d, c), (b, _)) in &acc.cat_drive {
            if *d == l {
                cats_m.insert(c.clone(), json!(b));
                scanned += b;
            }
        }
        let info = drives.iter().find(|d| d.letter == l);
        let dup_share = info.map(|d| d.kind == "network" && seen_vols.contains(&(d.total, d.free))).unwrap_or(false);
        if let Some(d) = info.filter(|d| d.kind == "network") {
            seen_vols.push((d.total, d.free));
        }
        if let Some(dr) = info.filter(|_| !dup_share) {
            let used = dr.total.saturating_sub(dr.free);
            let rest = used.saturating_sub(scanned);
            if rest > 0 {
                let prev = cats_m.get("system").and_then(|v| v.as_u64()).unwrap_or(0);
                cats_m.insert("system".into(), json!(prev + rest));
                let t = totals.entry("system".into()).or_insert((0, 0));
                t.0 += rest;
            }
        }
        let mut top: Vec<(&String, &u64)> = acc.d1.iter().filter(|(k, _)| k.chars().next().map(|c| c.to_ascii_uppercase()) == Some(l)).collect();
        top.sort_by(|a, b| b.1.cmp(a.1));
        drive_out.push(json!({
            "letter": l.to_string(),
            "label": info.map(|d| d.label.clone()).unwrap_or_default(),
            "kind": info.map(|d| d.kind).unwrap_or("fixed"),
            "total": info.map(|d| d.total).unwrap_or(0),
            "free": info.map(|d| d.free).unwrap_or(0),
            "scanned": scanned,
            "cats": cats_m,
            "top": top.iter().take(12).map(|(k, v)| json!({ "path": k, "bytes": v })).collect::<Vec<_>>(),
        }));
    }

    let mut months: Map<String, Value> = Map::new();
    for ((c, m), b) in &acc.months {
        let e = months.entry(c.clone()).or_insert_with(|| json!({}));
        e[m] = json!(b);
    }
    let mut drive_months: Map<String, Value> = Map::new();
    for ((d, m), b) in &acc.drive_months {
        let e = drive_months.entry(d.to_string()).or_insert_with(|| json!({}));
        e[m] = json!(b);
    }

    let mut sub: Vec<(&String, &u64)> = acc.d2.iter().collect();
    sub.sort_by(|a, b| b.1.cmp(a.1));
    let mut largest: Vec<&(u64, String, String)> = acc.largest.iter().map(|r| &r.0).collect();
    largest.sort_by(|a, b| b.0.cmp(&a.0));

    let mut dupes: Vec<Value> = acc
        .dupes
        .iter()
        .filter(|(_, (n, _))| *n > 1)
        .map(|((size, name), (n, path))| json!({ "name": name, "size": size, "count": n, "path": path, "reclaim": size * (*n as u64 - 1) }))
        .collect();
    dupes.sort_by(|a, b| b["reclaim"].as_u64().cmp(&a["reclaim"].as_u64()));
    dupes.truncate(60);

    let mut junk: Vec<&Junk> = acc.junk.iter().filter(|j| j.bytes > 0).collect();
    junk.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let junk_total: u64 = junk.iter().map(|j| j.bytes).sum();
    let mut rd: Vec<(&String, &(u64, u64))> = acc.reencode_dir.iter().collect();
    rd.sort_by(|a, b| b.1 .1.cmp(&a.1 .1));
    let mut dl: Vec<&(u64, String)> = acc.downloads_top.iter().map(|r| &r.0).collect();
    dl.sort_by(|a, b| b.0.cmp(&a.0));

    let mut totals_m = Map::new();
    for (c, (b, n)) in &totals {
        totals_m.insert(c.clone(), json!({ "bytes": b, "count": n }));
    }

    json!({
        "at": finished,
        "seconds": finished - started,
        "files": acc.files,
        "bytes": acc.bytes,
        "categories": cats,
        "drives": drive_out,
        "totals": totals_m,
        "months": months,
        "driveMonths": drive_months,
        "sub": sub.iter().take(60).map(|(k, v)| json!({ "path": k, "bytes": v })).collect::<Vec<_>>(),
        "largest": largest.iter().take(50).map(|(s, p, c)| json!({ "path": p, "bytes": s, "cat": c })).collect::<Vec<_>>(),
        "dupes": dupes,
        "junk": junk.iter().take(80).map(|j| json!({ "path": j.path, "kind": j.kind, "reason": j.reason, "bytes": j.bytes, "files": j.files })).collect::<Vec<_>>(),
        "junkTotal": junk_total,
        "reencode": {
            "save": REENCODE_SAVE,
            "cats": acc.reencode_cat.iter().map(|(c, (n, b))| (c.clone(), json!({ "count": n, "bytes": b }))).collect::<Map<_, _>>(),
            "folders": rd.iter().take(30).map(|(p, (n, b))| json!({ "path": p, "count": n, "bytes": b })).collect::<Vec<_>>(),
        },
        "downloadsOld": { "count": acc.downloads_old.0, "bytes": acc.downloads_old.1, "top": dl.iter().map(|(s, p)| json!({ "path": p, "bytes": s })).collect::<Vec<_>>() },
    })
}

// ---------- encode queue (an optional folder of queued re-encode jobs) ----------

/// Reads `queue-*.tsv` (`path\test GB saved\test min`) and `done.tsv` from the shared
/// encode runner folder. Missing folder = `null`.
pub fn encode_info(dir: &str) -> Value {
    let d = Path::new(dir);
    let Ok(rd) = fs::read_dir(d) else { return Value::Null };
    let mut queues = Vec::new();
    let mut pending_gb = 0.0;
    let mut pending_n = 0u64;
    for e in rd.filter_map(|e| e.ok()) {
        let name = e.file_name().to_string_lossy().to_string();
        if !(name.starts_with("queue-") && name.ends_with(".tsv")) {
            continue;
        }
        let txt = fs::read_to_string(e.path()).unwrap_or_default();
        let (mut n, mut gb, mut mins) = (0u64, 0.0f64, 0.0f64);
        for l in txt.lines() {
            let l = l.trim();
            if l.is_empty() || l.starts_with('#') {
                continue;
            }
            let f: Vec<&str> = l.split('\t').collect();
            n += 1;
            gb += f.get(1).and_then(|x| x.trim().parse::<f64>().ok()).unwrap_or(0.0);
            mins += f.get(2).and_then(|x| x.trim().parse::<f64>().ok()).unwrap_or(0.0);
        }
        pending_gb += gb;
        pending_n += n;
        queues.push(json!({ "name": name.trim_start_matches("queue-").trim_end_matches(".tsv"), "count": n, "gb": gb, "minutes": mins }));
    }
    let (mut ok, mut fail, mut saved) = (0u64, 0u64, 0.0f64);
    let mut by_month: HashMap<String, f64> = HashMap::new();
    if let Ok(txt) = fs::read_to_string(d.join("done.tsv")) {
        for l in txt.lines() {
            let f: Vec<&str> = l.split('\t').map(|x| x.trim()).collect();
            if f.iter().any(|x| x.eq_ignore_ascii_case("ok")) {
                ok += 1;
                // byte sizes: the first two big integers are old and new size
                let nums: Vec<u64> = f.iter().filter_map(|x| x.parse::<u64>().ok()).filter(|n| *n > 1_000_000).collect();
                if nums.len() >= 2 && nums[0] > nums[1] {
                    let g = (nums[0] - nums[1]) as f64 / GB;
                    saved += g;
                    // a date-looking field (2026-11-19…) gives the month
                    if let Some(m) = f.iter().find(|x| x.len() >= 7 && x.as_bytes().get(4) == Some(&b'-') && x[..4].parse::<u32>().is_ok()) {
                        *by_month.entry(m[..7].to_string()).or_insert(0.0) += g;
                    }
                }
            } else if f.iter().any(|x| x.eq_ignore_ascii_case("fail")) {
                fail += 1;
            }
        }
    }
    json!({ "dir": dir, "queues": queues, "pendingCount": pending_n, "pendingGb": pending_gb, "done": { "ok": ok, "fail": fail, "savedGb": saved, "byMonth": by_month } })
}

// ---------- overview for the dashboard ----------

fn read_jsonl(p: &Path, max: usize) -> Vec<Value> {
    let txt = fs::read_to_string(p).unwrap_or_default();
    let mut v: Vec<Value> = txt.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    if v.len() > max {
        // keep the newest `max`, thinning older ones evenly
        let step = v.len() as f64 / max as f64;
        v = (0..max).map(|i| v[((i as f64) * step) as usize].clone()).chain(std::iter::once(v.last().unwrap().clone())).collect();
    }
    v
}

pub fn overview(st: &Storage, cfg_json: &Value) -> Value {
    let cfg = ScanConfig::from_config(cfg_json);
    let drives: Vec<Value> = list_drives().iter().map(|d| d.to_json()).collect();
    let scan = fs::read_to_string(st.scan_latest()).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).unwrap_or(Value::Null);
    let status = st.status.lock().unwrap().clone();
    json!({
        "now": now_secs(),
        "drives": drives,
        "history": read_jsonl(&st.drives_log(), 2000),
        "scans": read_jsonl(&st.scans_log(), 400),
        "scan": scan,
        "status": status,
        "encode": encode_info(&cfg.encode_dir),
    })
}

/// Background loop: sample drive space every 20 minutes, and kick off the daily scan
/// (first one 3 minutes after launch if there has never been one).
pub fn spawn_sampler(st: StorageState, read_cfg: impl Fn() -> Value + Send + 'static) {
    std::thread::spawn(move || {
        background_priority();
        std::thread::sleep(Duration::from_secs(20));
        let booted = now_secs();
        loop {
            sample_drives(&st);
            let cfg = read_cfg();
            let enabled = cfg["storage"]["autoScan"].as_bool().unwrap_or(true);
            let last = st.last_scan_at();
            let due = now_secs() - last > 24 * 3600;
            if enabled && due && now_secs() - booted >= 180 {
                start_scan(&st, cfg);
            }
            std::thread::sleep(Duration::from_secs(if last == 0 { 200 } else { 20 * 60 }));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_shapes_and_system_remainder() {
        let mut acc = Acc::default();
        acc.cat_drive.insert(('C', "apps".into()), (40, 2));
        acc.cat_drive.insert(('F', "movies".into()), (100, 1));
        acc.months.insert(("movies".into(), "2026-11".into()), 100);
        acc.d1.insert("D:\\Media".into(), 100);
        let drives = vec![
            Drive { letter: 'C', label: "OS".into(), kind: "fixed", total: 1000, free: 900 },
            Drive { letter: 'F', label: "".into(), kind: "fixed", total: 500, free: 400 },
        ];
        let r = build_report(&acc, &drives, 0, 10);
        let c = r["drives"].as_array().unwrap().iter().find(|d| d["letter"] == "C").unwrap();
        assert_eq!(c["cats"]["system"], 60); // used 100 - scanned 40
        assert_eq!(r["totals"]["movies"]["bytes"], 100);
        assert_eq!(r["months"]["movies"]["2026-11"], 100);
    }

    #[test]
    fn config_parsing() {
        let v = json!({ "storage": { "rules": [{ "contains": "D:/Stuff", "category": "docs" }, { "contains": "x", "category": "bogus" }], "gamesDrive": "" } });
        let c = ScanConfig::from_config(&v);
        assert_eq!(c.rules.len(), 1);
        assert_eq!(c.rules[0].contains, "d:\\stuff");
        assert_eq!(c.games_drive, None);
        assert_eq!(ScanConfig::from_config(&json!({})).games_drive, Some('s'));
    }
}
