/**
 * AlpenStudio widget model v1 (portable JSON, stored in widget.definition_json).
 *  - Layout in normalised frame coordinates (0..1) + anchor → scales between 16:9 and 9:16;
 *    an optional `portrait` layout overrides positions for tall frames.
 *  - Animations are keyframed in SECONDS (never frames) → identical at 30/60/120 fps.
 *  - Data quality is visualised (interpolated/fallback/missing values get distinct styling, rule 9).
 */

export const WIDGET_TYPES = ['speedometer', 'digital', 'graph', 'minimap', 'gforce', 'bar', 'text', 'clock', 'elevation', 'image', 'script'] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

export const STREAMS = ['speed', 'altitude', 'heart_rate', 'distance', 'gforce', 'vertical_speed', 'position', 'time', 'temperature', 'cadence', 'slope'] as const;
export type StreamName = (typeof STREAMS)[number];

export const UNITS: Record<string, { base: string; factor: number; offset?: number }> = {
  'km/h': { base: 'm/s', factor: 3.6 }, 'm/s': { base: 'm/s', factor: 1 }, mph: { base: 'm/s', factor: 2.236936 }, kn: { base: 'm/s', factor: 1.943844 },
  m: { base: 'm', factor: 1 }, ft: { base: 'm', factor: 3.28084 }, km: { base: 'm', factor: 0.001 }, mi: { base: 'm', factor: 0.000621371 },
  bpm: { base: 'bpm', factor: 1 }, g: { base: 'g', factor: 1 }, '°C': { base: '°C', factor: 1 }, '°F': { base: '°C', factor: 1.8, offset: 32 },
  '%': { base: '%', factor: 1 }, rpm: { base: 'rpm', factor: 1 }, 'm/min': { base: 'm/s', factor: 60 },
};

export type Anchor = 'tl' | 'tc' | 'tr' | 'cl' | 'c' | 'cr' | 'bl' | 'bc' | 'br';

export interface Layout { x: number; y: number; w: number; h: number; anchor: Anchor }

export interface Keyframe { t: number; value: number; easing?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold' }
export interface Animation { property: 'opacity' | 'x' | 'y' | 'scale' | 'rotation'; keyframes: Keyframe[] }

export interface WidgetDefinition {
  version: 1;
  type: WidgetType;
  layout: Layout;
  portrait?: Layout;
  binding?: { stream: StreamName; unit?: string; decimals?: number; smoothingS?: number; min?: number; max?: number; windowS?: number };
  style?: {
    color?: string; accent?: string; background?: string; font?: string; fontWeight?: number; opacity?: number;
    label?: string; showUnit?: boolean; showQuality?: boolean; radius?: number; lineWidth?: number; shadow?: boolean;
  };
  text?: string;
  image?: { relPath: string };
  script?: { code: string };
  animations?: Animation[];
}

export const DEFAULT_STYLE = {
  color: '#FFFFFF', accent: '#33C3F0', background: '#00000080', font: 'Segoe UI, Inter, Arial, sans-serif', fontWeight: 700,
  opacity: 1, showUnit: true, showQuality: true, radius: 0.12, lineWidth: 1, shadow: true,
};

const DEFAULT_UNIT: Record<StreamName, string> = {
  speed: 'km/h', altitude: 'm', heart_rate: 'bpm', distance: 'km', gforce: 'g', vertical_speed: 'm/min', position: '', time: '', temperature: '°C', cadence: 'rpm', slope: '%',
};

export function defaultUnit(s: StreamName): string { return DEFAULT_UNIT[s]; }

/** JSON schema (subset accepted by Ollama structured outputs and MCP tool input). */
export const WIDGET_JSON_SCHEMA = {
  type: 'object',
  required: ['version', 'type', 'layout'],
  properties: {
    version: { type: 'integer', enum: [1] },
    type: { type: 'string', enum: [...WIDGET_TYPES] },
    layout: {
      type: 'object', required: ['x', 'y', 'w', 'h', 'anchor'],
      properties: {
        x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 },
        w: { type: 'number', minimum: 0.01, maximum: 1 }, h: { type: 'number', minimum: 0.01, maximum: 1 },
        anchor: { type: 'string', enum: ['tl', 'tc', 'tr', 'cl', 'c', 'cr', 'bl', 'bc', 'br'] },
      },
    },
    binding: {
      type: 'object', required: ['stream'],
      properties: {
        stream: { type: 'string', enum: [...STREAMS] }, unit: { type: 'string' }, decimals: { type: 'integer', minimum: 0, maximum: 4 },
        smoothingS: { type: 'number', minimum: 0, maximum: 10 }, min: { type: 'number' }, max: { type: 'number' }, windowS: { type: 'number', minimum: 1, maximum: 3600 },
      },
    },
    style: {
      type: 'object',
      properties: {
        color: { type: 'string' }, accent: { type: 'string' }, background: { type: 'string' }, font: { type: 'string' },
        fontWeight: { type: 'integer' }, opacity: { type: 'number', minimum: 0, maximum: 1 }, label: { type: 'string' },
        showUnit: { type: 'boolean' }, showQuality: { type: 'boolean' }, radius: { type: 'number' }, lineWidth: { type: 'number' }, shadow: { type: 'boolean' },
      },
    },
    text: { type: 'string' },
    animations: {
      type: 'array',
      items: {
        type: 'object', required: ['property', 'keyframes'],
        properties: {
          property: { type: 'string', enum: ['opacity', 'x', 'y', 'scale', 'rotation'] },
          keyframes: { type: 'array', items: { type: 'object', required: ['t', 'value'], properties: { t: { type: 'number' }, value: { type: 'number' }, easing: { type: 'string', enum: ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'] } } } },
        },
      },
    },
  },
} as const;

const COLOR = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i;

export function validateWidgetDefinition(input: unknown): { ok: true; value: WidgetDefinition } | { ok: false; errors: string[] } {
  const e: string[] = [];
  const o = input as Record<string, unknown>;
  if (!o || typeof o !== 'object') return { ok: false, errors: ['Definition muss ein Objekt sein'] };
  if (o.version !== 1) e.push('version muss 1 sein');
  if (!WIDGET_TYPES.includes(o.type as WidgetType)) e.push(`type muss einer von ${WIDGET_TYPES.join(', ')} sein`);
  const checkLayout = (l: unknown, name: string) => {
    const L = l as Record<string, unknown>;
    if (!L || typeof L !== 'object') { e.push(`${name} fehlt`); return; }
    for (const k of ['x', 'y', 'w', 'h']) {
      const v = L[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) e.push(`${name}.${k} muss Zahl 0..1 sein`);
    }
    if ((L.w as number) <= 0 || (L.h as number) <= 0) e.push(`${name}.w/h müssen > 0 sein`);
    if (!['tl', 'tc', 'tr', 'cl', 'c', 'cr', 'bl', 'bc', 'br'].includes(L.anchor as string)) e.push(`${name}.anchor ungültig`);
  };
  checkLayout(o.layout, 'layout');
  if (o.portrait !== undefined) checkLayout(o.portrait, 'portrait');
  const needsBinding = ['speedometer', 'digital', 'graph', 'bar', 'gforce', 'elevation'].includes(o.type as string);
  if (o.binding !== undefined || needsBinding) {
    const b = o.binding as Record<string, unknown> | undefined;
    if (!b || typeof b !== 'object') e.push('binding fehlt');
    else {
      if (!STREAMS.includes(b.stream as StreamName)) e.push(`binding.stream muss einer von ${STREAMS.join(', ')} sein`);
      if (b.unit !== undefined && b.unit !== '' && !(String(b.unit) in UNITS)) e.push(`binding.unit unbekannt: ${String(b.unit)}`);
      if (b.decimals !== undefined && (!Number.isInteger(b.decimals) || (b.decimals as number) < 0 || (b.decimals as number) > 4)) e.push('binding.decimals 0..4');
    }
  }
  const s = o.style as Record<string, unknown> | undefined;
  if (s !== undefined) {
    if (typeof s !== 'object') e.push('style muss Objekt sein');
    else for (const k of ['color', 'accent', 'background']) if (s[k] !== undefined && !COLOR.test(String(s[k]))) e.push(`style.${k} muss #RRGGBB(AA) sein`);
  }
  if (o.type === 'script' && typeof (o.script as { code?: unknown } | undefined)?.code !== 'string') e.push('script.code fehlt');
  if (o.animations !== undefined) {
    if (!Array.isArray(o.animations)) e.push('animations muss Array sein');
    else for (const a of o.animations as Animation[]) {
      if (!['opacity', 'x', 'y', 'scale', 'rotation'].includes(a?.property)) e.push('animation.property ungültig');
      if (!Array.isArray(a?.keyframes) || a.keyframes.some((k) => typeof k?.t !== 'number' || typeof k?.value !== 'number')) e.push('animation.keyframes ungültig');
    }
  }
  return e.length ? { ok: false, errors: e } : { ok: true, value: o as unknown as WidgetDefinition };
}

// ---------------------------------------------------------------- layout / animation math

export interface Rect { x: number; y: number; w: number; h: number }

/** Resolve normalised layout into pixels. Square-ish widgets keep aspect via min(w*W, h*H). */
export function resolveLayout(def: WidgetDefinition, W: number, H: number): Rect {
  const L = H > W && def.portrait ? def.portrait : def.layout;
  let w = L.w * W;
  let h = L.h * H;
  if (['speedometer', 'gforce', 'minimap'].includes(def.type)) {
    // round/square widgets keep their aspect: side = smaller of the two normalised extents
    w = h = Math.min(w, h);
  }
  const ax = L.anchor.endsWith('r') ? 1 : L.anchor.endsWith('l') ? 0 : 0.5;
  const ay = L.anchor.startsWith('b') ? 1 : L.anchor.startsWith('t') ? 0 : 0.5;
  return { x: L.x * W - ax * w, y: L.y * H - ay * h, w, h };
}

const EASE: Record<string, (x: number) => number> = {
  linear: (x) => x, easeIn: (x) => x * x, easeOut: (x) => 1 - (1 - x) * (1 - x),
  easeInOut: (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2), hold: () => 0,
};

/** Animated property value at time tSec (seconds, frame-rate independent). */
export function animValue(def: WidgetDefinition, prop: Animation['property'], tSec: number, base: number): number {
  const a = def.animations?.find((x) => x.property === prop);
  if (!a || !a.keyframes.length) return base;
  const k = [...a.keyframes].sort((p, q) => p.t - q.t);
  if (tSec <= k[0]!.t) return k[0]!.value;
  if (tSec >= k[k.length - 1]!.t) return k[k.length - 1]!.value;
  for (let i = 0; i < k.length - 1; i++) {
    const p = k[i]!;
    const q = k[i + 1]!;
    if (tSec >= p.t && tSec <= q.t) {
      const f = (EASE[p.easing ?? 'linear'] ?? EASE.linear!)((tSec - p.t) / Math.max(1e-9, q.t - p.t));
      return p.value + (q.value - p.value) * f;
    }
  }
  return base;
}

export function convertUnit(v: number, unit: string | undefined): number {
  if (!unit) return v;
  const u = UNITS[unit];
  return u ? v * u.factor + (u.offset ?? 0) : v;
}

/** Ready-made presets (library-wide). */
export function presetWidgets(): { name: string; type: WidgetType; definition: WidgetDefinition }[] {
  return [
    { name: 'Tacho km/h', type: 'speedometer', definition: { version: 1, type: 'speedometer', layout: { x: 0.04, y: 0.94, w: 0.2, h: 0.34, anchor: 'bl' }, portrait: { x: 0.05, y: 0.8, w: 0.45, h: 0.24, anchor: 'bl' }, binding: { stream: 'speed', unit: 'km/h', decimals: 0, smoothingS: 0.5, min: 0, max: 100 }, style: { label: 'SPEED' } } },
    { name: 'Höhe', type: 'digital', definition: { version: 1, type: 'digital', layout: { x: 0.96, y: 0.06, w: 0.16, h: 0.09, anchor: 'tr' }, portrait: { x: 0.95, y: 0.04, w: 0.42, h: 0.05, anchor: 'tr' }, binding: { stream: 'altitude', unit: 'm', decimals: 0 }, style: { label: 'ALT' } } },
    { name: 'Herzfrequenz', type: 'digital', definition: { version: 1, type: 'digital', layout: { x: 0.96, y: 0.17, w: 0.16, h: 0.09, anchor: 'tr' }, portrait: { x: 0.95, y: 0.1, w: 0.42, h: 0.05, anchor: 'tr' }, binding: { stream: 'heart_rate', unit: 'bpm', decimals: 0, smoothingS: 2 }, style: { label: 'HR', accent: '#FF4D6D' } } },
    { name: 'Höhenprofil', type: 'elevation', definition: { version: 1, type: 'elevation', layout: { x: 0.5, y: 0.95, w: 0.4, h: 0.14, anchor: 'bc' }, portrait: { x: 0.5, y: 0.95, w: 0.9, h: 0.1, anchor: 'bc' }, binding: { stream: 'altitude', unit: 'm', windowS: 600 } } },
    { name: 'Mini-Karte', type: 'minimap', definition: { version: 1, type: 'minimap', layout: { x: 0.96, y: 0.94, w: 0.2, h: 0.34, anchor: 'br' }, portrait: { x: 0.95, y: 0.8, w: 0.4, h: 0.22, anchor: 'br' }, binding: { stream: 'position' } } },
    { name: 'G-Kraft', type: 'gforce', definition: { version: 1, type: 'gforce', layout: { x: 0.04, y: 0.16, w: 0.12, h: 0.2, anchor: 'tl' }, portrait: { x: 0.05, y: 0.11, w: 0.25, h: 0.14, anchor: 'tl' }, binding: { stream: 'gforce', unit: 'g', decimals: 1, smoothingS: 0.3, max: 3 } } },
    { name: 'Uhrzeit', type: 'clock', definition: { version: 1, type: 'clock', layout: { x: 0.04, y: 0.06, w: 0.18, h: 0.07, anchor: 'tl' }, portrait: { x: 0.05, y: 0.04, w: 0.42, h: 0.045, anchor: 'tl' }, binding: { stream: 'time' } } },
  ];
}
