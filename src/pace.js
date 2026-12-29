// Runs the glass glow and flow animations at a fixed low rate.
//
// They animate a gradient angle, a filter or a background position, so every step
// repaints the card. Left to CSS they step once per display refresh, which on a
// 240 Hz monitor means ~240 repaints a second per window for a slow drift. Pausing
// them and moving their clock from a timer keeps the same motion and speed, and
// lets the browser sleep between steps.
export const STEPS_PER_SECOND = 30;

let timer = null;
let paced = [];
let last = 0;

const endless = (a) => a.effect?.getComputedTiming().iterations === Infinity;
// The ring and inner glow are ::before/::after, which only a subtree query returns.
// Their target is still the card, so animations inside the card are left alone.
const glowOf = (card) => card.getAnimations({ subtree: true }).filter((a) => a.effect?.target === card && endless(a));

/** Call after applyAppearance: picks up whatever glow the card has now. */
export function paceGlow(card, now = () => performance.now()) {
  paced = glowOf(card);
  for (const a of paced) a.pause();
  if (!paced.length) {
    clearInterval(timer);
    timer = null;
    return;
  }
  if (timer !== null) return; // already ticking: keep the rhythm across re-renders
  last = now();
  timer = setInterval(() => {
    const t = now();
    // The real elapsed time, so a late timer never slows the glow down.
    for (const a of paced) a.currentTime = (a.currentTime ?? 0) + (t - last);
    last = t;
  }, 1000 / STEPS_PER_SECOND);
}
