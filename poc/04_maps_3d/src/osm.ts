/**
 * OSM (Overpass) piste / lift extraction -> GeoJSON.
 * Data licence: ODbL 1.0 – "© OpenStreetMap contributors". Downloaded data is untrusted:
 * only whitelisted tags are copied (length-capped), coordinates are validated numerically.
 */

export type Difficulty = 'novice' | 'easy' | 'intermediate' | 'advanced' | 'expert' | 'freeride' | 'unknown';

export interface LineFeature {
  type: 'Feature';
  id: string;
  properties: Record<string, string | number>;
  geometry: { type: 'LineString'; coordinates: [number, number][] };
}
export interface FeatureCollection {
  type: 'FeatureCollection';
  features: LineFeature[];
}

/** Overpass QL for downhill pistes and aerialways inside a bbox (S,W,N,E). */
export function overpassQuery(bbox: [number, number, number, number]): string {
  const b = bbox.join(',');
  return [
    '[out:json][timeout:90];',
    '(',
    `  way["piste:type"="downhill"](${b});`,
    `  relation["piste:type"="downhill"](${b});`,
    `  way["aerialway"~"^(cable_car|gondola|mixed_lift|chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet)$"](${b});`,
    ');',
    'out geom tags;',
  ].join('\n');
}

const KEEP_TAGS = ['name', 'ref', 'piste:type', 'piste:difficulty', 'piste:grooming', 'piste:name', 'piste:ref', 'aerialway', 'aerialway:occupancy', 'area'];

interface OverpassElement {
  type: 'way' | 'relation' | 'node';
  id: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }[];
}

function validCoord(lat: unknown, lon: unknown): boolean {
  return typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function pickTags(tags: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!tags || typeof tags !== 'object') return out;
  for (const k of KEEP_TAGS) {
    const v = tags[k];
    if (typeof v === 'string') out[k] = v.slice(0, 200);
  }
  return out;
}

export function normalizeDifficulty(d: string | undefined): Difficulty {
  switch (d) {
    case 'novice':
    case 'easy':
    case 'intermediate':
    case 'advanced':
    case 'expert':
    case 'freeride':
      return d;
    default:
      return 'unknown';
  }
}

function toLine(geom: { lat: number; lon: number }[] | undefined): [number, number][] | null {
  if (!Array.isArray(geom) || geom.length < 2) return null;
  const c: [number, number][] = [];
  for (const p of geom) {
    if (!p || !validCoord(p.lat, p.lon)) return null;
    c.push([Math.round(p.lon * 1e7) / 1e7, Math.round(p.lat * 1e7) / 1e7]);
  }
  return c;
}

/** Convert an Overpass JSON response into separate piste / lift collections (ways + relation member ways). */
export function overpassToGeoJSON(json: { elements?: OverpassElement[] }): { pistes: FeatureCollection; lifts: FeatureCollection } {
  const pistes: LineFeature[] = [];
  const lifts: LineFeature[] = [];
  const seenPisteWays = new Set<number>();
  const elements = Array.isArray(json?.elements) ? json.elements : [];
  for (const el of elements) {
    if (el?.type !== 'way' || !Number.isInteger(el.id)) continue;
    const tags = pickTags(el.tags);
    const coords = toLine(el.geometry);
    if (!coords) continue;
    if (tags['aerialway']) {
      lifts.push({ type: 'Feature', id: `w${el.id}`, properties: { ...tags, osm: `way/${el.id}` }, geometry: { type: 'LineString', coordinates: coords } });
    } else if (tags['piste:type'] === 'downhill') {
      seenPisteWays.add(el.id);
      pistes.push({
        type: 'Feature',
        id: `w${el.id}`,
        properties: { ...tags, difficulty: normalizeDifficulty(tags['piste:difficulty']), osm: `way/${el.id}` },
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  }
  for (const el of elements) {
    if (el?.type !== 'relation' || !Number.isInteger(el.id)) continue;
    const tags = pickTags(el.tags);
    for (const m of Array.isArray(el.members) ? el.members : []) {
      if (m?.type !== 'way' || seenPisteWays.has(m.ref)) continue;
      const coords = toLine(m.geometry);
      if (!coords) continue;
      seenPisteWays.add(m.ref);
      pistes.push({
        type: 'Feature',
        id: `r${el.id}w${m.ref}`,
        properties: { ...tags, difficulty: normalizeDifficulty(tags['piste:difficulty']), osm: `relation/${el.id}` },
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  }
  return { pistes: { type: 'FeatureCollection', features: pistes }, lifts: { type: 'FeatureCollection', features: lifts } };
}

/** Haversine distance in metres between [lon,lat] points. */
export function haversine(a: [number, number], b: [number, number]): number {
  const R = 6371008.8;
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function lineLength(c: [number, number][]): number {
  let d = 0;
  for (let i = 1; i < c.length; i++) d += haversine(c[i - 1], c[i]);
  return d;
}

export function countBy(fc: FeatureCollection, key: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of fc.features) {
    const v = String(f.properties[key] ?? 'unknown');
    out[v] = (out[v] ?? 0) + 1;
  }
  return out;
}
