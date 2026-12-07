import ICAL from 'ical.js';

/**
 * Parse one ICS feed and return concrete occurrences overlapping [from, to).
 * Handles recurring events (RRULE/EXDATE), moved/cancelled instances
 * (RECURRENCE-ID), all-day events and embedded VTIMEZONEs.
 */
export function occurrences(icsText, from, to, meta = {}) {
  const root = new ICAL.Component(ICAL.parse(icsText));

  for (const vtz of root.getAllSubcomponents('vtimezone')) {
    try {
      ICAL.TimezoneService.register(new ICAL.Timezone(vtz));
    } catch {
      /* ignore bad tz blocks */
    }
  }

  const masters = new Map();
  const exceptions = [];
  for (const v of root.getAllSubcomponents('vevent')) {
    const ev = new ICAL.Event(v);
    if (ev.isRecurrenceException()) exceptions.push(ev);
    else masters.set(ev.uid, ev);
  }
  for (const ex of exceptions) {
    const m = masters.get(ex.uid);
    if (m) m.relateException(ex);
    else masters.set(`${ex.uid}#${ex.recurrenceId}`, ex);
  }

  const out = [];
  const push = (summary, start, end, status) => {
    if ((status || '').toUpperCase() === 'CANCELLED') return;
    const allDay = start.isDate;
    const s = start.toJSDate();
    let e = end ? end.toJSDate() : new Date(s.getTime() + (allDay ? 864e5 : 0));
    if (e <= s) e = new Date(s.getTime() + (allDay ? 864e5 : 0));
    if (e > from && s < to) {
      out.push({ title: summary || '(No title)', start: s, end: e, allDay, ...meta });
    }
  };

  const fromT = ICAL.Time.fromJSDate(from, false);
  for (const ev of masters.values()) {
    const status = ev.component.getFirstPropertyValue('status');
    if (!ev.isRecurring()) {
      push(ev.summary, ev.startDate, ev.endDate, status);
      continue;
    }
    const it = ev.iterator();
    let next;
    let guard = 0;
    while ((next = it.next()) && guard++ < 5000) {
      const jsStart = next.toJSDate();
      if (jsStart >= to) break;
      // skip quickly through the distant past
      if (next.compare(fromT) < 0 && jsStart.getTime() < from.getTime() - 40 * 864e5) continue;
      const det = ev.getOccurrenceDetails(next);
      const st = det.item.component.getFirstPropertyValue('status');
      push(det.item.summary, det.startDate, det.endDate, st);
    }
  }
  return out;
}
