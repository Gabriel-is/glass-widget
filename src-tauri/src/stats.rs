//! PC vitals for the stats panel: CPU, RAM, NVIDIA GPU (NVML), network, disks,
//! plus recent serious Windows events translated into plain English.
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Instant;
use sysinfo::{Components, Disks, Networks, ProcessesToUpdate, System};

pub struct Stats {
    sys: System,
    nets: Networks,
    disks: Disks,
    comps: Components,
    last_net: Option<(Instant, u64, u64)>,
    nvml: Option<nvml_wrapper::Nvml>,
    nvml_tried: bool,
    tick: u64,
}

impl Stats {
    pub fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_all();
        sys.refresh_memory();
        Stats {
            sys,
            nets: Networks::new_with_refreshed_list(),
            disks: Disks::new_with_refreshed_list(),
            comps: Components::new_with_refreshed_list(),
            last_net: None,
            nvml: None,
            nvml_tried: false,
            tick: 0,
        }
    }

    fn gpu(&mut self) -> Value {
        use nvml_wrapper::enum_wrappers::device::{Clock, TemperatureSensor, TemperatureThreshold};
        if !self.nvml_tried {
            self.nvml_tried = true;
            self.nvml = nvml_wrapper::Nvml::init().ok();
        }
        let Some(nvml) = &self.nvml else { return Value::Null };
        let Ok(dev) = nvml.device_by_index(0) else { return Value::Null };
        let util = dev.utilization_rates().ok();
        let mem = dev.memory_info().ok();
        let (hot, crit) = gpu_limits(
            dev.temperature_threshold(TemperatureThreshold::GpuMax).ok(),
            dev.temperature_threshold(TemperatureThreshold::Slowdown).ok(),
        );
        json!({
            "temp_hot": hot,
            "temp_crit": crit,
            "name": dev.name().ok(),
            "util": util.as_ref().map(|u| u.gpu),
            "temp": dev.temperature(TemperatureSensor::Gpu).ok(),
            "mem_used": mem.as_ref().map(|m| m.used),
            "mem_total": mem.as_ref().map(|m| m.total),
            "power_w": dev.power_usage().ok().map(|mw| mw as f64 / 1000.0),
            "fan": dev.fan_speed(0).ok(),
            "clock_mhz": dev.clock_info(Clock::Graphics).ok(),
        })
    }

    pub fn snapshot(&mut self) -> Value {
        self.tick += 1;
        self.sys.refresh_cpu_all();
        self.sys.refresh_memory();
        self.nets.refresh();
        if self.tick % 15 == 1 {
            self.disks.refresh_list();
            self.sys.refresh_processes(ProcessesToUpdate::All, true);
        } else {
            self.disks.refresh();
        }
        self.comps.refresh();

        // network throughput since last sample
        let (rx, tx) = self.nets.iter().fold((0u64, 0u64), |a, (_, n)| (a.0 + n.total_received(), a.1 + n.total_transmitted()));
        let now = Instant::now();
        let (rx_bps, tx_bps) = match self.last_net {
            Some((t, prx, ptx)) => {
                let dt = now.duration_since(t).as_secs_f64().max(0.001);
                ((rx.saturating_sub(prx) as f64 / dt), (tx.saturating_sub(ptx) as f64 / dt))
            }
            None => (0.0, 0.0),
        };
        self.last_net = Some((now, rx, tx));

        // CPU temperature: whatever sensor Windows exposes (may be none without admin)
        let cpu_temp = self
            .comps
            .iter()
            .filter(|c| {
                let l = c.label().to_lowercase();
                l.contains("cpu") || l.contains("package") || l.contains("core") || l.contains("tz") || l.contains("thermal")
            })
            .map(|c| c.temperature())
            .filter(|t| t.is_finite() && *t > 5.0 && *t < 125.0)
            .fold(None, |m: Option<f32>, t| Some(m.map_or(t, |m| m.max(t))));

        let cpu_crit_reported = self
            .comps
            .iter()
            .filter_map(|c| c.critical())
            .filter(|t| t.is_finite() && *t > 60.0 && *t < 130.0)
            .fold(None, |m: Option<f32>, t| Some(m.map_or(t, |m| m.max(t))));
        let (cpu_hot, cpu_crit) = cpu_limits(cpu_crit_reported);

        let cpus = self.sys.cpus();
        let cpu_name = cpus.first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
        let freq = cpus.first().map(|c| c.frequency()).unwrap_or(0);

        let disks: Vec<Value> = self
            .disks
            .iter()
            .filter(|d| d.total_space() > 1_000_000_000)
            .map(|d| json!({
                "mount": d.mount_point().to_string_lossy(),
                "total": d.total_space(),
                "free": d.available_space(),
            }))
            .collect();

        let mut procs: Vec<(String, f32)> = self
            .sys
            .processes()
            .values()
            .map(|p| (p.name().to_string_lossy().to_string(), p.cpu_usage()))
            .collect();
        procs.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let ncpu = cpus.len().max(1) as f32;
        let top: Vec<Value> = procs.into_iter().take(3).map(|(n, c)| json!({"name": n, "cpu": c / ncpu})).collect();

        json!({
            "cpu": { "name": cpu_name, "usage": self.sys.global_cpu_usage(), "mhz": freq, "temp": cpu_temp, "temp_hot": cpu_hot, "temp_crit": cpu_crit, "cores": cpus.len() },
            "mem": { "used": self.sys.used_memory(), "total": self.sys.total_memory() },
            "gpu": self.gpu(),
            "net": { "rx_bps": rx_bps, "tx_bps": tx_bps },
            "disks": disks,
            "top": top,
            "uptime": System::uptime(),
            "host": System::host_name(),
        })
    }
}

pub type StatsState = Mutex<Stats>;

// ---------- Windows event log ----------

/// GPU temperature limits in °C: (hot = top of the healthy range, where the bar
/// turns fully red; crit = where the card starts hardware throttling).
/// NVIDIA's GpuMax is the max operating temperature; Slowdown is hardware throttling.
pub fn gpu_limits(gpu_max: Option<u32>, slowdown: Option<u32>) -> (f64, f64) {
    let sane = |t: Option<u32>| t.filter(|t| (60..=120).contains(t)).map(|t| t as f64);
    let crit = sane(slowdown);
    let hot = sane(gpu_max)
        .or(crit.map(|c| c - 5.0))
        .unwrap_or(87.0);
    let crit = crit.filter(|c| *c > hot).unwrap_or(hot + 8.0);
    (hot, crit)
}

/// CPU limits in °C. Intel desktop chips throttle at TjMax (100 °C on most
/// current parts); treat 5 °C under that as the top of the healthy range.
pub fn cpu_limits(critical: Option<f32>) -> (f64, f64) {
    let crit = critical.map(|c| c as f64).unwrap_or(100.0);
    (crit - 5.0, crit)
}

/// A Windows event translated for humans: a short headline, one sentence on
/// why it might matter, a category bucket (drives the copy-to-Claude prompt)
/// and a severity.
pub struct Explained {
    pub text: String,
    pub why: &'static str,
    pub category: &'static str,
    pub severity: &'static str,
}

fn ex(text: impl Into<String>, why: &'static str, category: &'static str, severity: &'static str) -> Explained {
    Explained { text: text.into(), why, category, severity }
}

pub fn explain(_log: &str, source: &str, id: u32, desc: &str) -> Option<Explained> {
    let s = source.to_lowercase();
    let first = desc.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").to_string();
    // Known noise that isn't worth acting on.
    if s.contains("distributedcom") || s.contains("dcom") { return None; }
    if s.contains("perflib") || s.contains("ese") && id == 455 { return None; }
    let r = match (s.as_str(), id) {
        (x, 41) if x.contains("kernel-power") => ex("Lost power or crashed without a clean shutdown",
            "Once after a power cut is fine; if it repeats it points to the power supply, overheating or an unstable overclock.", "power", "high"),
        (x, 6008) if x.contains("eventlog") => ex("The last shutdown was unexpected",
            "Usually paired with a crash or power loss; only matters if it keeps happening.", "power", "med"),
        (x, _) if x.contains("whea") => ex("Hardware error reported (CPU, memory or PCIe)",
            "The hardware itself flagged a fault; repeats can mean failing RAM, too much heat, or an overclock that isn't stable.", "hardware", "high"),
        (x, 7) | (x, 153) if x == "disk" => ex("A drive had read errors",
            "A drive may be starting to fail; make sure what's on it is backed up.", "disk", "high"),
        (x, 55) | (x, 98) if x.contains("ntfs") => ex("File system problems found",
            "Files on that drive could be damaged; a disk check (chkdsk) can repair it.", "filesystem", "high"),
        (x, 4101) if x.contains("display") => ex("Graphics driver stopped responding and recovered",
            "A one-off is common; frequent ones mean a driver problem, GPU heat or an unstable GPU overclock.", "gpu", "med"),
        (x, 13) | (x, 14) | (x, 153) if x.contains("nvlddmkm") => ex("NVIDIA driver error",
            "Often fixed by updating or cleanly reinstalling the driver; repeats under load can point to heat or power.", "gpu", "med"),
        (x, 161) if x.contains("volmgr") => ex("Windows couldn't save a crash dump",
            "Not harmful by itself, but it means the next crash will be harder to diagnose.", "crashdump", "low"),
        (x, 1001) if x.contains("bugcheck") => ex("Recovered from a blue-screen crash",
            "Blue screens come from drivers or hardware; the stop code in the details says which.", "bsod", "high"),
        (x, i) if x.contains("service control manager") && [7000, 7001, 7009, 7011, 7023, 7024, 7031, 7034].contains(&i) => {
            let name = first.split(" service").next().unwrap_or("A service").trim_start_matches("The ").to_string();
            ex(format!("{name} service failed or stopped"),
                "Background services break features quietly; only matters if something you use depends on it.", "service", "low")
        }
        ("application error", 1000) => {
            let app = first.split("application name: ").nth(1).or_else(|| first.split("application name:").nth(1))
                .and_then(|r| r.split(',').next()).unwrap_or("An app").trim().to_string();
            ex(format!("{app} crashed"),
                "One crash is noise; the same app crashing repeatedly usually needs an update, a reinstall or a plugin removed.", "app-crash", "low")
        }
        ("application hang", 1002) => ex("An app froze and was closed",
            "Worth a look only if the same app keeps freezing.", "app-hang", "low"),
        _ => ex(format!("{source} reported an error"),
            "Not one the widget recognizes; probably harmless once, worth a look if it repeats.", "other", "low"),
    };
    Some(r)
}

#[cfg(windows)]
fn query_log(log: &str, hours: u32) -> String {
    use std::os::windows::process::CommandExt;
    let q = format!("*[System[(Level=1 or Level=2) and TimeCreated[timediff(@SystemTime) <= {}]]]", hours as u64 * 3_600_000);
    std::process::Command::new("wevtutil")
        .args(["qe", log, &format!("/q:{q}"), "/f:text", "/c:40", "/rd:true"])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default()
}
#[cfg(not(windows))]
fn query_log(_log: &str, _hours: u32) -> String { String::new() }

pub fn parse_events(log: &str, text: &str) -> Vec<Value> {
    let mut out = Vec::new();
    for block in text.split("Event[").skip(1) {
        let field = |name: &str| {
            block.lines().find_map(|l| l.trim_start().strip_prefix(&format!("{name}:")).map(|v| v.trim().to_string()))
        };
        let source = field("Source").unwrap_or_default();
        let id: u32 = field("Event ID").and_then(|v| v.parse().ok()).unwrap_or(0);
        let date = field("Date").unwrap_or_default();
        let level = field("Level").unwrap_or_default();
        let desc = block.split("Description:").nth(1).unwrap_or("").to_string();
        if let Some(e) = explain(log, &source, id, &desc) {
            let sev = if level.eq_ignore_ascii_case("critical") { "high" } else { e.severity };
            let raw: String = desc.trim().chars().take(1500).collect();
            out.push(json!({
                "log": log, "source": source, "id": id, "level": level, "date": date, "first": date,
                "text": e.text, "why": e.why, "category": e.category, "severity": sev, "raw": raw,
            }));
        }
    }
    out
}

pub fn recent_events(hours: u32) -> Value {
    let mut all = parse_events("System", &query_log("System", hours));
    all.extend(parse_events("Application", &query_log("Application", hours)));
    // Collapse repeats of the same message.
    let mut seen: Vec<(String, usize)> = Vec::new();
    let mut uniq: Vec<Value> = Vec::new();
    for e in all {
        let key = format!("{}|{}|{}", e["source"].as_str().unwrap_or(""), e["id"], e["text"].as_str().unwrap_or(""));
        if let Some((_, idx)) = seen.iter().find(|(k, _)| *k == key) {
            let c = uniq[*idx]["count"].as_u64().unwrap_or(1) + 1;
            uniq[*idx]["count"] = json!(c);
            // Logs are read newest first, so later repeats are older.
            uniq[*idx]["first"] = e["date"].clone();
        } else {
            seen.push((key, uniq.len()));
            let mut e = e;
            e["count"] = json!(1);
            uniq.push(e);
        }
    }
    let rank = |s: &str| match s { "high" => 0, "med" => 1, _ => 2 };
    uniq.sort_by_key(|e| rank(e["severity"].as_str().unwrap_or("low")));
    Value::Array(uniq)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gpu_limits_prefer_driver_values() {
        assert_eq!(gpu_limits(Some(88), Some(95)), (88.0, 95.0));
        assert_eq!(gpu_limits(None, Some(93)), (88.0, 93.0));
        assert_eq!(gpu_limits(None, None), (87.0, 95.0));
        // nonsense from the driver falls back
        assert_eq!(gpu_limits(Some(0), Some(500)), (87.0, 95.0));
        // slowdown below gpu_max gets pushed above it
        assert_eq!(gpu_limits(Some(90), Some(85)), (90.0, 98.0));
    }

    #[test]
    fn cpu_limits_default_to_intel_tjmax() {
        assert_eq!(cpu_limits(None), (95.0, 100.0));
        assert_eq!(cpu_limits(Some(105.0)), (100.0, 105.0));
    }

    #[test]
    fn parses_wevtutil_text() {
        let t = "Event[0]:\n  Log Name: System\n  Source: Microsoft-Windows-Kernel-Power\n  Date: 2026-11-18T07:12:01.000\n  Event ID: 41\n  Task: N/A\n  Level: Critical\n  Description: \nThe system has rebooted without cleanly shutting down first.\n\nEvent[1]:\n  Log Name: System\n  Source: Microsoft-Windows-DistributedCOM\n  Date: 2026-11-18T07:13:01.000\n  Event ID: 10016\n  Level: Error\n  Description: \nnoise\n";
        let v = parse_events("System", t);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0]["severity"], "high");
        assert!(v[0]["text"].as_str().unwrap().to_lowercase().contains("lost power"));
        assert_eq!(v[0]["category"], "power");
        assert!(v[0]["raw"].as_str().unwrap().contains("rebooted without cleanly"));
        assert!(!v[0]["why"].as_str().unwrap().is_empty());
    }
    #[test]
    fn app_crash_names_the_app() {
        let t = "Event[0]:\n  Source: Application Error\n  Event ID: 1000\n  Level: Error\n  Description: \nFaulting application name: chrome.exe, version: 1.0\n";
        let v = parse_events("Application", t);
        assert_eq!(v[0]["text"], "chrome.exe crashed");
        assert_eq!(v[0]["category"], "app-crash");
    }
    #[test]
    fn unknown_events_get_a_generic_bucket() {
        let e = explain("System", "SomeVendorDriver", 42, "Something odd happened").unwrap();
        assert_eq!(e.category, "other");
        assert_eq!(e.text, "SomeVendorDriver reported an error");
    }
}
