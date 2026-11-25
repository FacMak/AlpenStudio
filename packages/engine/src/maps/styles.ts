/**
 * MapLibre style builders for the five Telemyra map styles + an alpha-overlay style.
 * No symbol layers (no glyph/sprite dependency) -> styles are fully snapshot-able as
 * plain raster/raster-dem/GeoJSON. Labels/cards are drawn by Telemyra's own 2D layer.
 */

export type StyleId = 'topo-light' | 'topo-dark' | 'satellite' | 'schematic-light' | 'schematic-dark';
export const STYLE_IDS: StyleId[] = ['topo-light', 'topo-dark', 'satellite', 'schematic-light', 'schematic-dark'];
export const STYLE_NAMES: Record<StyleId, string> = {
  'topo-light': 'Topografisch hell',
  'topo-dark': 'Topografisch dunkel',
  satellite: 'Satellit',
  'schematic-light': 'Schematisch hell',
  'schematic-dark': 'Schematisch dunkel',
};

export interface SourceDef { id: string; tiles: string[]; tileSize: number; minzoom: number; maxzoom: number; attribution: string; licence: string; }

export const SOURCES = {
  terrarium: {
    id: 'terrarium',
    tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
    tileSize: 256, minzoom: 0, maxzoom: 14,
    attribution: 'Terrain Tiles (AWS Open Data, Mapzen/Tilezen): includes DGM Österreich © data.gv.at, SRTM, GMTED, ETOPO1',
    licence: 'mixed open (see tilezen/joerd attribution)',
  },
  bmapOrtho: {
    id: 'bmap-ortho',
    tiles: ['https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg'],
    tileSize: 256, minzoom: 0, maxzoom: 19,
    attribution: 'Orthofoto: basemap.at (CC BY 4.0)', licence: 'CC-BY-4.0',
  },
  bmapHidpi: {
    id: 'bmap-hidpi',
    tiles: ['https://mapsneu.wien.gv.at/basemap/bmaphidpi/normal/google3857/{z}/{y}/{x}.jpeg'],
    tileSize: 256, minzoom: 0, maxzoom: 19,
    attribution: 'Karte: basemap.at (CC BY 4.0)', licence: 'CC-BY-4.0',
  },
  bmapGrau: {
    id: 'bmap-grau',
    tiles: ['https://mapsneu.wien.gv.at/basemap/bmapgrau/normal/google3857/{z}/{y}/{x}.png'],
    tileSize: 256, minzoom: 0, maxzoom: 19,
    attribution: 'Karte: basemap.at (CC BY 4.0)', licence: 'CC-BY-4.0',
  },
} satisfies Record<string, SourceDef>;

export const OSM_ATTRIBUTION = 'Pisten/Lifte © OpenStreetMap contributors (ODbL)';

export const DIFFICULTY_COLORS: Record<string, string> = {
  novice: '#2bb24c', easy: '#1f6fe0', intermediate: '#e0262b', advanced: '#111111', expert: '#111111', freeride: '#f28c18', unknown: '#8a8a8a',
};

interface Palette { bg: string; hsShadow: string; hsHighlight: string; hsAccent: string; hsExag: number; lift: string; liftCasing: string; route: string; routeDone: string; casing: string; pisteOpacity: number; }

const PALETTES: Record<StyleId, Palette> = {
  'topo-light': { bg: '#eef0ec', hsShadow: '#3d4a5a', hsHighlight: '#ffffff', hsAccent: '#6b7a8a', hsExag: 0.35, lift: '#222222', liftCasing: '#ffffff', route: '#ff2d95', routeDone: '#ffd400', casing: '#ffffff', pisteOpacity: 0.85 },
  'topo-dark': { bg: '#10151c', hsShadow: '#000000', hsHighlight: '#56657a', hsAccent: '#20303f', hsExag: 0.5, lift: '#e8e8e8', liftCasing: '#000000', route: '#ff4fb0', routeDone: '#ffe14d', casing: '#000000', pisteOpacity: 0.9 },
  satellite: { bg: '#20262c', hsShadow: '#000000', hsHighlight: '#ffffff', hsAccent: '#000000', hsExag: 0.15, lift: '#ffffff', liftCasing: '#000000', route: '#ff2d95', routeDone: '#ffe14d', casing: '#000000', pisteOpacity: 0.55 },
  'schematic-light': { bg: '#f6f7f9', hsShadow: '#8b97a8', hsHighlight: '#ffffff', hsAccent: '#b7c1cf', hsExag: 0.6, lift: '#333a44', liftCasing: '#ffffff', route: '#ff2d95', routeDone: '#ff8a00', casing: '#ffffff', pisteOpacity: 1 },
  'schematic-dark': { bg: '#0d1320', hsShadow: '#000000', hsHighlight: '#3a4a66', hsAccent: '#1b2740', hsExag: 0.7, lift: '#cfd8e6', liftCasing: '#0d1320', route: '#ff4fb0', routeDone: '#00e0ff', casing: '#0d1320', pisteOpacity: 1 },
};

export interface StyleOptions {
  style: StyleId;
  /** 'full' = map + overlay, 'alpha' = transparent background, only route/marker (terrain still used for draping). */
  mode: 'full' | 'alpha';
  exaggeration: number;
  pistes: unknown; // GeoJSON FeatureCollection (inline -> part of the snapshot)
  lifts: unknown;
  route: unknown; // full route LineString feature
}

const rasterSrc = (s: SourceDef) => ({ type: 'raster', tiles: s.tiles, tileSize: s.tileSize, minzoom: s.minzoom, maxzoom: s.maxzoom, attribution: s.attribution });

export function buildStyle(o: StyleOptions): Record<string, unknown> {
  const p = PALETTES[o.style];
  const dem = SOURCES.terrarium;
  const sources: Record<string, unknown> = {
    'dem-terrain': { type: 'raster-dem', encoding: 'terrarium', tiles: dem.tiles, tileSize: 256, maxzoom: dem.maxzoom, attribution: dem.attribution },
    route: { type: 'geojson', data: o.route },
    'route-done': { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    rider: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
  };
  const layers: Record<string, unknown>[] = [];
  const full = o.mode === 'full';
  if (full) {
    sources['dem-hillshade'] = { type: 'raster-dem', encoding: 'terrarium', tiles: dem.tiles, tileSize: 256, maxzoom: dem.maxzoom };
    sources['pistes'] = { type: 'geojson', data: o.pistes, attribution: OSM_ATTRIBUTION };
    sources['lifts'] = { type: 'geojson', data: o.lifts };
    layers.push({ id: 'bg', type: 'background', paint: { 'background-color': p.bg } });
    if (o.style === 'satellite') {
      sources['base'] = rasterSrc(SOURCES.bmapOrtho);
      layers.push({ id: 'base', type: 'raster', source: 'base', paint: { 'raster-fade-duration': 0 } });
    } else if (o.style === 'topo-light') {
      sources['base'] = rasterSrc(SOURCES.bmapHidpi);
      layers.push({ id: 'base', type: 'raster', source: 'base', paint: { 'raster-fade-duration': 0, 'raster-saturation': -0.2 } });
    } else if (o.style === 'topo-dark') {
      sources['base'] = rasterSrc(SOURCES.bmapGrau);
      // brightness-min/max swapped = inversion -> dark topographic look from the grey basemap
      layers.push({ id: 'base', type: 'raster', source: 'base', paint: { 'raster-fade-duration': 0, 'raster-brightness-min': 0.85, 'raster-brightness-max': 0.08, 'raster-contrast': 0.1 } });
    }
    layers.push({
      id: 'hillshade', type: 'hillshade', source: 'dem-hillshade',
      paint: { 'hillshade-shadow-color': p.hsShadow, 'hillshade-highlight-color': p.hsHighlight, 'hillshade-accent-color': p.hsAccent, 'hillshade-exaggeration': p.hsExag },
    });
    layers.push({ id: 'pistes-casing', type: 'line', source: 'pistes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.casing, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.5, 15, 6], 'line-opacity': 0.6 * p.pisteOpacity } });
    layers.push({
      id: 'pistes', type: 'line', source: 'pistes', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'difficulty'], 'novice', DIFFICULTY_COLORS.novice, 'easy', DIFFICULTY_COLORS.easy, 'intermediate', DIFFICULTY_COLORS.intermediate, 'advanced', o.style.endsWith('dark') ? '#c8c8c8' : DIFFICULTY_COLORS.advanced, 'expert', o.style.endsWith('dark') ? '#c8c8c8' : DIFFICULTY_COLORS.expert, 'freeride', DIFFICULTY_COLORS.freeride, DIFFICULTY_COLORS.unknown],
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 15, 3.5],
        'line-opacity': p.pisteOpacity,
      },
    });
    layers.push({ id: 'lifts-casing', type: 'line', source: 'lifts', paint: { 'line-color': p.liftCasing, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 15, 4] } });
    layers.push({ id: 'lifts', type: 'line', source: 'lifts', paint: { 'line-color': p.lift, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 15, 2], 'line-dasharray': [3, 1] } });
  }
  layers.push({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': full ? p.casing : '#000000', 'line-width': 7, 'line-opacity': full ? 0.7 : 0.45 } });
  layers.push({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.route, 'line-width': 4, 'line-opacity': 0.8 } });
  layers.push({ id: 'route-done', type: 'line', source: 'route-done', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.routeDone, 'line-width': 5 } });
  layers.push({ id: 'rider-halo', type: 'circle', source: 'rider', paint: { 'circle-radius': 14, 'circle-color': p.routeDone, 'circle-opacity': 0.35, 'circle-pitch-alignment': 'viewport' } });
  layers.push({ id: 'rider', type: 'circle', source: 'rider', paint: { 'circle-radius': 7, 'circle-color': '#ffffff', 'circle-stroke-color': p.route, 'circle-stroke-width': 3, 'circle-pitch-alignment': 'viewport' } });
  return {
    version: 8,
    name: `telemyra-${o.style}-${o.mode}`,
    sources,
    layers,
    terrain: { source: 'dem-terrain', exaggeration: o.exaggeration },
    transition: { duration: 0, delay: 0 },
  };
}

/** Attribution lines a rendered frame/export must carry for a given style. */
export function attributionFor(style: StyleId): string[] {
  const out = [SOURCES.terrarium.attribution, OSM_ATTRIBUTION];
  if (style === 'satellite') out.unshift(SOURCES.bmapOrtho.attribution);
  if (style === 'topo-light' || style === 'topo-dark') out.unshift(SOURCES.bmapHidpi.attribution);
  return out;
}
