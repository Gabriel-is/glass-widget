// Home workout plan for the optional "Home workout" tile, by weekday.
// A simple weekly split (Mon push / Tue pull / Wed core + mobility / Thu legs /
// Fri shoulders & arms / Sat long walk or ride / Sun rest) using only basic home gear:
// parallettes, rings + pull-up bar, a kettlebell, a weight vest, bands, mat, foam roller.

export const PLAN = {
  1: {
    name: 'Push', min: 40,
    items: [
      ['Warm-up', 'Wrist circles + 2×6 scap push-ups'],
      ['Parallette push-ups', '4 × 8–12, slow down (vest once 12 is easy)'],
      ['Pike push-ups, feet on couch', '3 × 6–10'],
      ['Dips (parallettes or chair)', '3 × 6–10, to ~90°'],
      ['Ring push-ups', '2 × 1–2 short of failure'],
      ['Band overhead triceps', '3 × 15'],
      ['Feet-up V core circuit', '2 rounds']
    ]
  },
  2: {
    name: 'Pull', min: 35, note: 'Stop any set that hurts.',
    items: [
      ['Warm-up', '10 active hangs (scap pulls) + band pull-aparts × 15'],
      ['Ring rows', '4 × 8–12 (walk feet forward to make it harder)'],
      ['Pull-up negatives', '3 × 3, 4 s down (skip if anything hurts)'],
      ['Ring or band face pulls', '3 × 15'],
      ['Prone Y raises', '3 × 8'],
      ['Single-arm KB row, right only heavy', '3 × 10 (left: light band)'],
      ['Dead bug', '3 × 6 per side']
    ]
  },
  3: {
    name: 'Core + mobility', min: 30,
    items: [
      ['Hardstyle side plank', '3 × 10 s per side, max tension'],
      ['Bird dog hold', '5 × 10 s per side'],
      ['Glute bridge hold', '3 × 30 s'],
      ['Dead bug hold', '5 slow holds per side'],
      ['Suitcase hold, 30 lb KB', '2 × 30 s per side'],
      ['Stomach vacuums', '10 × 10–15 s'],
      ['Hip flexor stretch + deep squat hang', '3 × 20 s per side, 2 min squat'],
      ['Yoga', '15–20 min']
    ]
  },
  4: {
    name: 'Legs', min: 40, note: 'No jumping or running; slow and controlled.',
    items: [
      ['Goblet squat, 30 lb KB', '4 × 10, 2 s pause at the bottom'],
      ['Split squat', '3 × 8–12 per leg (vest to progress)'],
      ['Single-leg RDL, KB', '3 × 8 per leg'],
      ['Hamstring heel slides (rings or socks)', '3 × 8'],
      ['KB glute bridge', '3 × 12–15, squeeze at top'],
      ['Horse stance hold', '3 × 45–60 s'],
      ['Calf raises off a step', '3 × 15, slow lowering']
    ]
  },
  5: {
    name: 'Shoulders + arms', min: 35, note: 'Keep curls light and controlled.',
    items: [
      ['Pike push-ups', '3 × 8'],
      ['Single-arm KB press', '3 × 8 per side (left lighter if needed)'],
      ['Band lateral raises', '3 × 15'],
      ['Band face pulls', '3 × 15'],
      ['Diamond push-ups', '3 × 1–2 short of failure'],
      ['Band curls', '3 × 12, easy on the left'],
      ['Plank', '3 × 45 s']
    ]
  },
  6: {
    name: 'Long walk or ride', min: 60,
    items: [
      ['Zone-2 walk or bike', '45–60 min, can talk but not sing'],
      ['Foam roll + stretch', '10 min: quads, hips, upper back']
    ]
  },
  0: {
    name: 'Rest + yoga', min: 30,
    items: [
      ['Yoga', '20 min, easy flow'],
      ['Easy walk', '20–40 min']
    ]
  }
};

export const today = (d = new Date()) => PLAN[d.getDay()];
