// Pure helpers for the PC stats panel (kept separate so they can be unit-tested).

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Base layout widths; the panel is drawn at these and scaled to the window. */
export const BASE = { small: 360, large: 1080 };
export const ZMIN = 0.75;
export const ZMAX = 3;

/** Zoom factor for a window this wide in the given mode. */
export function zoomFor(width, mode) {
  return clamp(width / (BASE[mode] || BASE.small), ZMIN, ZMAX);
}

const COOL = 30; // °C where the temperature bar starts

/**
 * Where a temperature sits between cool and the top of the healthy range.
 * f: 0–1 bar fill. state: ok | warm | over (past healthy) | crit (throttling).
 * hue: green (140) until halfway, then through yellow and orange to red (0).
 */
export function tempLevel(t, hot, crit) {
  if (t == null || !hot) return null;
  const f = clamp((t - COOL) / (hot - COOL), 0, 1);
  const state = t >= (crit ?? hot + 8) ? 'crit' : t >= hot ? 'over' : f >= 0.8 ? 'warm' : 'ok';
  const hue = f <= 0.5 ? 140 : Math.round(140 - ((f - 0.5) / 0.5) * 140);
  return { f, state, hue };
}

/** What each event bucket is, and what's worth checking — goes into the copy prompt. */
export const CATEGORIES = {
  power: { label: 'Unexpected shutdown / power loss', checks: 'whether it lines up with a power cut or a crash, Reliability Monitor around that time, PSU health and wattage for this GPU, CPU/GPU temperatures under load, any overclock or XMP/EXPO memory profile, and Windows Fast Startup.' },
  hardware: { label: 'Hardware error (WHEA)', checks: 'the WHEA error source and component in the raw message, memory stability (Windows Memory Diagnostic or MemTest86), XMP/EXPO and CPU overclocks or undervolts, temperatures, and BIOS/chipset updates.' },
  disk: { label: 'Drive read errors', checks: 'which physical disk this is, its SMART health (CrystalDiskInfo or `Get-PhysicalDisk | Get-StorageReliabilityCounter`), cables/slot, and backing up anything important on it first.' },
  filesystem: { label: 'File system corruption (NTFS)', checks: 'which volume is affected, running `chkdsk <drive>: /scan` then `/f` if needed, and whether the drive underneath is healthy (SMART).' },
  gpu: { label: 'Graphics driver crash / reset', checks: 'NVIDIA driver version and a clean reinstall (DDU), GPU temperatures and power draw under load, any GPU overclock or undervolt, PCIe power cabling, and what app was running at the time.' },
  bsod: { label: 'Blue screen (bugcheck)', checks: 'the stop code and parameters in the raw message, the minidump in C:\\Windows\\Minidump (WinDbg `!analyze -v`), recently updated drivers, RAM stability and overclocks.' },
  crashdump: { label: 'Crash dump not saved', checks: 'page file size and location, the crash dump setting in System Properties > Startup and Recovery, and free space on C:.' },
  service: { label: 'Windows service failure', checks: 'what the service does and whether I need it, its recovery/startup settings in services.msc, related app updates, and any errors just before it in the System log.' },
  'app-crash': { label: 'App crash', checks: 'the faulting module named in the raw message (that usually tells you which DLL, plugin or driver is at fault), app updates or a reinstall, overlays/injectors, and whether it repeats.' },
  'app-hang': { label: 'App freeze', checks: 'which app it was, whether it repeats, and common causes (disk stalls, antivirus scans, GPU driver, plugins).' },
  other: { label: 'Unrecognized Windows error', checks: 'what this source and event ID mean, whether it is known noise or worth fixing, and what to do if it keeps repeating.' },
};

const gbs = (b) => (b / 1024 ** 3).toFixed(0);

/** A self-contained prompt to paste into Claude about one event. */
export function buildPrompt(e, s) {
  const cat = CATEGORIES[e.category] || CATEGORIES.other;
  const when = e.count > 1 && e.first && e.first !== e.date
    ? `${e.count} times in the last 24 hours (first ${e.first}, most recently ${e.date})`
    : `${e.count > 1 ? e.count + ' times' : 'once'} in the last 24 hours, at ${e.date}`;
  const pc = s ? [s.host, s.cpu?.name, s.gpu?.name, s.mem ? `${gbs(s.mem.total)} GB RAM` : null].filter(Boolean).join(' · ') : '';
  return [
    'My Windows PC logged this event. Explain what it means in plain language, whether I should actually care, and what to do about it. If you want me to run anything, say which shell (PowerShell or Command Prompt) and whether it needs to run as admin.',
    '',
    `Summary: ${e.text}. ${e.why || ''}`.trim(),
    `Category: ${cat.label}`,
    `Event: ${e.log || '?'} log · source "${e.source || '?'}" · event ID ${e.id ?? '?'}${e.level ? ' · level ' + e.level : ''}`,
    `How often: ${when}`,
    pc ? `PC: ${pc}` : null,
    '',
    'Raw event message:',
    '"""',
    (e.raw || '(none)').trim(),
    '"""',
    '',
    `Worth checking for this kind of event: ${cat.checks}`,
  ].filter((l) => l !== null).join('\n');
}
