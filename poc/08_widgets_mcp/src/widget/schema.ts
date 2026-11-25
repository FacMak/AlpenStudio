/**
 * Telemyra widget model v1 (PoC 8). Single source of truth = zod schema;
 * JSON Schema is derived (z.toJSONSchema) for MCP, Ollama structured output and file validation.
 *
 * Principles:
 *  - Layout is resolution- AND aspect-independent: normalized anchors (0..1) inside a safe area,
 *    sizes in units of the frame's SHORT edge ("minDim"), optional per-orientation overrides.
 *  - All animation times are in SECONDS (never frames) -> identical output at 30/60/120 fps.
 *  - Data bindings name canonical telemetry keys (PoC 3 model) + target unit + smoothing window in seconds.
 *  - Data quality (measured/interpolated/estimated/fallback/missing) is always rendered visibly (spec rule 9).
 */
import { z } from 'zod';

export const WIDGET_SCHEMA_VERSION = 1;

export const WIDGET_TYPES = [
  'speed_gauge', 'digital', 'altitude_graph', 'minimap', 'gforce', 'heart_rate', 'text', 'image', 'progress', 'script',
] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

export const ANCHORS = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'] as const;
export type Anchor = (typeof ANCHORS)[number];

export const STREAM_KEYS = ['speed', 'speed3d', 'altitude', 'heart_rate', 'position', 'accl', 'gforce', 'distance', 'cadence', 'temperature', 'course'] as const;

export const UNITS = ['m/s', 'km/h', 'mph', 'kn', 'm', 'ft', 'km', 'mi', 'bpm', 'g', 'm/s2', 'deg', 'C', 'F', 'rpm', 'none'] as const;
export type Unit = (typeof UNITS)[number];

export const Color = z.string().regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'color must be #RRGGBB or #RRGGBBAA');
const Unit01 = z.number().min(0).max(1);

export const EASINGS = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'step', 'back-out'] as const;
export type Easing = (typeof EASINGS)[number];

export const Keyframe = z.strictObject({
  t: z.number().min(0).describe('time in seconds relative to widget start (FPS-independent)'),
  v: z.number(),
  ease: z.enum(EASINGS).default('ease-in-out').describe('easing of the segment that ENDS at this keyframe'),
});

export const Animation = z.strictObject({
  property: z.enum(['opacity', 'scale', 'offsetX', 'offsetY', 'rotation']),
  keyframes: z.array(Keyframe).min(1).max(64),
});

export const Binding = z.strictObject({
  stream: z.string().min(1).max(64).describe('canonical telemetry key, e.g. speed, altitude, heart_rate, position, accl'),
  component: z.int().min(0).max(3).default(0),
  unit: z.enum(UNITS).optional().describe('target display unit; source unit comes from the stream'),
  smoothingS: z.number().min(0).max(30).default(0).describe('centered moving-average window in seconds (sample-based, not frame-based)'),
  decimals: z.int().min(0).max(4).default(0),
  prefix: z.string().max(16).default(''),
  suffix: z.string().max(16).default(''),
  maxGapS: z.number().min(0).max(60).default(2).describe('gap between samples above which the value counts as missing'),
});

export const QualityStyle = z.strictObject({
  showBadges: z.boolean().default(true),
  interpolatedPrefix: z.string().max(4).default('~'),
  estimatedPrefix: z.string().max(4).default('≈'),
  fallbackColor: Color.default('#ffb020'),
  missingText: z.string().max(8).default('--'),
});

export const Style = z.strictObject({
  color: Color.default('#ffffff'),
  accent: Color.default('#e63c2e'),
  background: Color.default('#00000080'),
  fontFamily: z.string().max(64).default('sans-serif'),
  fontWeight: z.enum(['normal', 'bold']).default('bold'),
  /** relative to widget box short edge */
  strokeRel: z.number().min(0).max(0.5).default(0.06),
  shadow: z.number().min(0).max(1).default(0.5),
  opacity: Unit01.default(1),
  cornerRel: z.number().min(0).max(0.5).default(0.08),
  quality: QualityStyle.default(QualityStyle.parse({})),
});

const SafeArea = z.strictObject({ top: z.number().min(0).max(0.4), right: z.number().min(0).max(0.4), bottom: z.number().min(0).max(0.4), left: z.number().min(0).max(0.4) });

const Placement = z.strictObject({
  anchor: z.enum(ANCHORS).describe('which point of the widget box is pinned to (x,y)'),
  x: Unit01.describe('0..1 inside the safe area, left->right'),
  y: Unit01.describe('0..1 inside the safe area, top->bottom'),
  size: z.number().min(0.02).max(1).describe('box height in units of the frame SHORT edge (width = size*aspect)'),
});

export const Layout = z.strictObject({
  ...Placement.shape,
  aspect: z.number().min(0.05).max(40).default(1).describe('box width / height'),
  safeArea: SafeArea.default({ top: 0.05, right: 0.05, bottom: 0.05, left: 0.05 }),
  /** aspect-aware rule: keep the box fully inside the safe area (shift first, then shrink uniformly; never squash) */
  clamp: z.boolean().default(true),
  /** optional overrides applied when the output frame is portrait (h > w) or landscape */
  portrait: Placement.partial().optional(),
  landscape: Placement.partial().optional(),
});

const GaugeProps = z.strictObject({ min: z.number().default(0), max: z.number().default(100), startDeg: z.number().min(-360).max(360).default(135), sweepDeg: z.number().min(10).max(360).default(270), majorTicks: z.int().min(0).max(40).default(10), minorTicks: z.int().min(0).max(10).default(4), showNeedle: z.boolean().default(true), label: z.string().max(24).default('') });
const DigitalProps = z.strictObject({ label: z.string().max(24).default('') });
const GraphProps = z.strictObject({ windowS: z.number().min(5).max(86400).default(120), fill: z.boolean().default(true), label: z.string().max(24).default('') });
const MapProps = z.strictObject({ trackWidthRel: z.number().min(0.002).max(0.1).default(0.02), shape: z.enum(['square', 'round']).default('round') });
const GforceProps = z.strictObject({ maxG: z.number().min(0.5).max(10).default(2), trailS: z.number().min(0).max(10).default(1.5) });
const HrProps = z.strictObject({ zones: z.array(z.number()).max(6).default([120, 140, 160, 175]), label: z.string().max(24).default('') });
const TextProps = z.strictObject({ text: z.string().max(200), align: z.enum(['left', 'center', 'right']).default('center') });
const ImageProps = z.strictObject({ svg: z.string().max(200_000).optional(), relPath: z.string().max(512).optional(), fit: z.enum(['contain', 'cover']).default('contain') });
const ProgressProps = z.strictObject({ min: z.number().default(0), max: z.number().default(1), mode: z.enum(['value', 'time']).default('time'), durationS: z.number().min(0.1).default(60) });
const ScriptProps = z.strictObject({ source: z.string().max(50_000), engine: z.enum(['quickjs', 'isolated-vm']).default('quickjs'), streams: z.array(z.string()).max(8).default([]) });

const base = {
  schemaVersion: z.literal(WIDGET_SCHEMA_VERSION),
  id: z.string().max(64).optional(),
  name: z.string().min(1).max(80),
  binding: Binding.optional(),
  style: Style.default(Style.parse({})),
  layout: Layout,
  animations: z.array(Animation).max(16).default([]),
  /** visibility window in seconds relative to sequence start (absent = always) */
  visibleFromS: z.number().min(0).optional(),
  visibleToS: z.number().min(0).optional(),
};

export const WidgetDef = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('speed_gauge'), props: GaugeProps.default(GaugeProps.parse({})) }),
  z.strictObject({ ...base, type: z.literal('digital'), props: DigitalProps.default(DigitalProps.parse({})) }),
  z.strictObject({ ...base, type: z.literal('altitude_graph'), props: GraphProps.default(GraphProps.parse({})) }),
  z.strictObject({ ...base, type: z.literal('minimap'), props: MapProps.default(MapProps.parse({})) }),
  z.strictObject({ ...base, type: z.literal('gforce'), props: GforceProps.default(GforceProps.parse({})) }),
  z.strictObject({ ...base, type: z.literal('heart_rate'), props: HrProps.default(HrProps.parse({})) }),
  z.strictObject({ ...base, type: z.literal('text'), props: TextProps }),
  z.strictObject({ ...base, type: z.literal('image'), props: ImageProps }),
  z.strictObject({ ...base, type: z.literal('progress'), props: ProgressProps.default(ProgressProps.parse({})) }),
  z.strictObject({ ...base, type: z.literal('script'), props: ScriptProps }),
]);
export type WidgetDef = z.infer<typeof WidgetDef>;
export type WidgetInput = z.input<typeof WidgetDef>;
export type LayoutDef = z.infer<typeof Layout>;
export type AnimationDef = z.infer<typeof Animation>;
export type BindingDef = z.infer<typeof Binding>;
export type StyleDef = z.infer<typeof Style>;

export const WidgetSet = z.strictObject({
  schemaVersion: z.literal(WIDGET_SCHEMA_VERSION),
  name: z.string().min(1).max(80),
  widgets: z.array(WidgetDef).max(64),
});
export type WidgetSet = z.infer<typeof WidgetSet>;

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] };

export function formatIssues(err: z.ZodError): string[] {
  return err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}

export function validateWidget(input: unknown): Validated<WidgetDef> {
  const r = WidgetDef.safeParse(input);
  return r.success ? { ok: true, value: r.data } : { ok: false, errors: formatIssues(r.error) };
}

export function validateWidgetSet(input: unknown): Validated<WidgetSet> {
  const r = WidgetSet.safeParse(input);
  return r.success ? { ok: true, value: r.data } : { ok: false, errors: formatIssues(r.error) };
}

/** JSON Schema (draft 2020-12) of the widget model – for MCP clients, file validation, docs. */
export function widgetJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(WidgetDef, { io: 'input' }) as Record<string, unknown>;
}
