// Facility symbols: a white glyph on a circle in the facility type's colour (SVG picture markers).
// Used on the map (knowledge graph layer, graph query results, facilities along a route) and in the link chart.

const STROKE = 'fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
// Glyphs drawn in a 24×24 box, centred on (12,12)
const GLYPHS = {
  // anchor
  SeaPort: `<g ${STROKE}><circle cx="12" cy="6.2" r="1.7"/><path d="M12 7.9v10.3M8.6 10.6h6.8M6.2 13.2c0 3.2 2.6 5.3 5.8 5.3s5.8-2.1 5.8-5.3M6.2 13.2l-1.2 1.3M17.8 13.2l1.2 1.3"/></g>`,
  // ferry: hull, cabin, waves
  FerryPort: `<g ${STROKE}><path d="M5 13.5h14l-2.2 3.6H7.2z"/><path d="M8.5 13.5v-3h6v3M10.5 10.5V8.3h2.4v2.2"/><path d="M5 19.3c1.2 0 1.2-.8 2.4-.8s1.2.8 2.4.8 1.2-.8 2.4-.8 1.2.8 2.4.8 1.2-.8 2.4-.8"/></g>`,
  // plane
  Airport: `<path fill="#fff" d="M12 4.3c.7 0 1.1.7 1.1 1.6v4.3l5.6 3.3v1.7l-5.6-1.7v3.5l1.7 1.3v1.4L12 19l-2.8.7v-1.4l1.7-1.3v-3.5l-5.6 1.7v-1.7l5.6-3.3V5.9c0-.9.4-1.6 1.1-1.6z"/>`,
  // train front
  RailStation: `<g ${STROKE}><rect x="7" y="5" width="10" height="11" rx="2.2"/><path d="M7 10.5h10M9.5 13.3h.01M14.5 13.3h.01M9 16l-1.8 3M15 16l1.8 3"/></g>`,
  // snowflake
  ColdStorage: `<g ${STROKE}><path d="M12 4.5v15M5.5 8.2l13 7.6M5.5 15.8l13-7.6M10.2 5.8 12 7.4l1.8-1.6M10.2 18.2 12 16.6l1.8 1.6"/></g>`,
  // factory
  SpecialTerminal: `<g ${STROKE}><path d="M5 18.5V11l4 2.4V11l4 2.4V7h3.2v11.5z"/><path d="M5 18.5h14"/></g>`,
  // truck
  RoadTerminal: `<g ${STROKE}><path d="M4.5 8.5h9v7.5h-9zM13.5 11h3.4l2.3 2.6V16h-5.7"/><circle cx="8" cy="16.8" r="1.5"/><circle cx="16.3" cy="16.8" r="1.5"/></g>`,
  // warehouse
  RailWarehouse: `<g ${STROKE}><path d="M4.8 10.5 12 6l7.2 4.5v8H4.8z"/><path d="M8.5 18.5v-5h7v5M8.5 15.8h7"/></g>`,
};

const cache = new Map();
/** Picture-marker symbol for a facility type; null when the type has no glyph (use a plain dot). */
export function facilitySymbol(type, color, size = 18, ring = "#ffffff") {
  const glyph = GLYPHS[type];
  if (!glyph) return null;
  const key = `${type}|${color}|${size}|${ring}`;
  if (!cache.has(key)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="${color}" stroke="${ring}" stroke-width="1.5"/>${glyph}</svg>`;
    cache.set(key, { type: "picture-marker", url: `data:image/svg+xml;base64,${btoa(svg)}`, width: size, height: size });
  }
  return { ...cache.get(key) };
}
export const hasGlyph = (type) => Boolean(GLYPHS[type]);
