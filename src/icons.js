// Inline stroke icons (white, inherit size).
const svg = (size, body, sw = 1.4) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const cloud = 'M7 19h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 19z';
const cloudHigh = 'M7 16h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 16z';

const bodies = {
  sun: '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"></path>',
  partly: '<circle cx="8" cy="8" r="3"></circle><path d="M8 2v1M2 8h1M3.8 3.8l.7.7M12.2 3.8l-.7.7"></path><path d="M9 20h9a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.4 1.6A3.2 3.2 0 0 0 9 20z"></path>',
  partlyNight: '<path d="M11 6.5A4 4 0 0 1 5.5 2a4 4 0 1 0 5.5 4.5z"></path><path d="M9 20h9a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.4 1.6A3.2 3.2 0 0 0 9 20z"></path>',
  cloud: `<path d="${cloud}"></path>`,
  fog: `<path d="${cloudHigh}"></path><path d="M5 19h14M7 22h10"></path>`,
  rain: `<path d="${cloudHigh}"></path><path d="M8 19l-1 3M12 19l-1 3M16 19l-1 3"></path>`,
  snow: `<path d="${cloudHigh}"></path><path d="M8 20h.01M12 21h.01M16 20h.01M10 23h.01M14 23h.01"></path>`,
  storm: `<path d="${cloudHigh}"></path><path d="M12 16l-2 4h4l-2 4"></path>`,
  chevron: '<path d="M9 6l6 6-6 6"></path>',
  chevronL: '<path d="M15 6l-6 6 6 6"></path>',
  gear: '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"></path>',
  collapse: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"></path>'
};

export function icon(name, size = 24, sw) {
  return svg(size, bodies[name] || bodies.cloud, sw);
}
