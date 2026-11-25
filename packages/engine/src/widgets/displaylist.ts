/**
 * Display-list bridge for programmable widgets.
 *
 * User code NEVER touches the real canvas. Inside the sandbox it gets a recording `ctx` whose calls are
 * serialized as JSON ops. The host validates every op against a strict whitelist (method name, arg count,
 * finite numbers, bounded strings, color syntax) and replays it onto the real Skia context.
 * => no host object, no native handle, no function crosses the boundary; only plain JSON data.
 */
export type DrawOp = ['m', string, ...(number | string)[]] | ['p', string, number | string];

export const MAX_OPS = 20_000;

/** method -> [minArgs, maxArgs, index of string args] */
const METHODS: Record<string, [number, number, number[]]> = {
  beginPath: [0, 0, []], closePath: [0, 0, []], moveTo: [2, 2, []], lineTo: [2, 2, []],
  arc: [5, 6, []], arcTo: [5, 5, []], rect: [4, 4, []], roundRect: [5, 5, []], ellipse: [7, 8, []],
  quadraticCurveTo: [4, 4, []], bezierCurveTo: [6, 6, []],
  fill: [0, 0, []], stroke: [0, 0, []], clip: [0, 0, []],
  fillRect: [4, 4, []], strokeRect: [4, 4, []], clearRect: [4, 4, []],
  fillText: [3, 4, [0]], strokeText: [3, 4, [0]],
  save: [0, 0, []], restore: [0, 0, []], translate: [2, 2, []], rotate: [1, 1, []], scale: [2, 2, []],
  setLineDash: [0, 8, []],
};
const PROPS: Record<string, 'color' | 'num' | 'font' | 'enum'> = {
  fillStyle: 'color', strokeStyle: 'color', lineWidth: 'num', globalAlpha: 'num', font: 'font',
  textAlign: 'enum', textBaseline: 'enum', lineCap: 'enum', lineJoin: 'enum', shadowBlur: 'num', shadowColor: 'color',
};
const ENUMS = new Set(['left', 'right', 'center', 'start', 'end', 'top', 'middle', 'bottom', 'alphabetic', 'hanging', 'butt', 'round', 'square', 'bevel', 'miter']);
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(,\s*[\d.]+\s*)?\)|[a-z]{3,20})$/;
const FONT_RE = /^(italic |bold |normal )*[\d.]{1,6}px [\w\s,'"-]{1,64}$/;

export function validateOps(raw: unknown): DrawOp[] {
  if (!Array.isArray(raw)) throw new Error('display list must be an array');
  if (raw.length > MAX_OPS) throw new Error(`display list too long (${raw.length} > ${MAX_OPS})`);
  const out: DrawOp[] = [];
  for (const op of raw) {
    if (!Array.isArray(op) || op.length < 2) throw new Error('bad op');
    const [kind, name, ...args] = op as unknown[];
    if (kind === 'm') {
      const spec = typeof name === 'string' ? METHODS[name] : undefined;
      if (!spec || !Object.hasOwn(METHODS, name as string)) throw new Error(`method not allowed: ${String(name)}`);
      if (args.length < spec[0] || args.length > spec[1]) throw new Error(`${name}: bad arg count`);
      args.forEach((a, i) => {
        if (spec[2].includes(i)) { if (typeof a !== 'string' || a.length > 200) throw new Error(`${name}: bad string arg`); }
        else if (typeof a !== 'number' || !Number.isFinite(a) || Math.abs(a) > 1e6) throw new Error(`${name}: bad numeric arg`);
      });
      out.push(['m', name as string, ...(args as (number | string)[])]);
    } else if (kind === 'p') {
      const t = typeof name === 'string' && Object.hasOwn(PROPS, name) ? PROPS[name] : undefined;
      const v = args[0];
      if (!t || args.length !== 1) throw new Error(`property not allowed: ${String(name)}`);
      if (t === 'num' && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e4)) throw new Error(`${name}: bad number`);
      if (t === 'color' && (typeof v !== 'string' || !COLOR_RE.test(v))) throw new Error(`${name}: bad color`);
      if (t === 'font' && (typeof v !== 'string' || !FONT_RE.test(v))) throw new Error(`${name}: bad font`);
      if (t === 'enum' && (typeof v !== 'string' || !ENUMS.has(v))) throw new Error(`${name}: bad value`);
      out.push(['p', name as string, v as number | string]);
    } else throw new Error('bad op kind');
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function replayOps(ctx: any, ops: DrawOp[]): void {
  let depth = 0;
  ctx.save();
  try {
    for (const op of ops) {
      if (op[0] === 'p') { ctx[op[1]] = op[2]; continue; }
      const name = op[1];
      if (name === 'save') depth++;
      if (name === 'restore') { if (depth === 0) continue; depth--; }
      if (name === 'setLineDash') { ctx.setLineDash(op.slice(2)); continue; }
      ctx[name](...op.slice(2));
    }
  } finally {
    while (depth-- > 0) ctx.restore();
    ctx.restore();
  }
}

/** JS source injected into the sandbox before user code: a recording ctx. */
export const SANDBOX_PRELUDE = `
const __ops = [];
const __MAX = ${MAX_OPS};
const __push = (o) => { if (__ops.length >= __MAX) throw new Error('too many draw ops'); __ops.push(o); };
const __methods = ${JSON.stringify(Object.keys(METHODS))};
const __props = ${JSON.stringify(Object.keys(PROPS))};
const ctx = {};
for (const m of __methods) ctx[m] = (...a) => { __push(['m', m, ...a]); };
for (const p of __props) Object.defineProperty(ctx, p, { set(v) { __push(['p', p, v]); }, get() { return undefined; } });
Object.freeze(ctx);
// determinism: no wall clock, seeded random (same frame at same t => same pixels)
let __seed = 1;
Math.random = () => { __seed = (__seed * 1103515245 + 12345) & 0x7fffffff; return __seed / 0x7fffffff; };
Date.now = () => 0;
`;

/** appended after user code: per-frame entry point returning the JSON display list */
export const SANDBOX_SUFFIX = `
;globalThis.__frame = (dataJson, t, w, h) => {
  __ops.length = 0; __seed = 1;
  if (typeof draw !== 'function') throw new Error('script must define function draw(ctx, data, t, size)');
  draw(ctx, JSON.parse(dataJson), t, { w, h });
  return JSON.stringify(__ops);
};`;
