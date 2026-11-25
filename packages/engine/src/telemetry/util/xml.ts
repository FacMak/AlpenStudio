/**
 * Tiny dependency-free XML parser (non-validating) sufficient for GPX/KML/Slopes
 * Metadata. Keeps namespace prefixes in names; serialize() re-emits unknown
 * subtrees for lossless raw preservation.
 */
export interface XElement {
  name: string;
  attrs: Record<string, string>;
  children: XElement[];
  text: string; // concatenated direct text (trimmed)
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
}

function esc(s: string, attr = false): string {
  let r = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (attr) r = r.replace(/"/g, '&quot;');
  return r;
}

export function parseXml(src: string): XElement {
  const root: XElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XElement[] = [root];
  const texts: string[][] = [[]];
  let i = 0;
  const n = src.length;
  if (src.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      texts[texts.length - 1]!.push(src.slice(i));
      break;
    }
    if (lt > i) texts[texts.length - 1]!.push(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const e = src.indexOf(']]>', lt + 9);
      texts[texts.length - 1]!.push('\u0000CDATA' + src.slice(lt + 9, e < 0 ? n : e));
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src[lt + 1] === '?' || src[lt + 1] === '!') {
      const e = src.indexOf('>', lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    const gt = findTagEnd(src, lt);
    const tag = src.slice(lt + 1, gt);
    i = gt + 1;
    if (tag[0] === '/') {
      const el = stack.pop()!;
      el.text = joinText(texts.pop()!);
      if (!stack.length) throw new Error('unbalanced XML');
      continue;
    }
    const selfClose = tag.endsWith('/');
    const body = selfClose ? tag.slice(0, -1) : tag;
    const m = /^([^\s/>]+)/.exec(body)!;
    const el: XElement = { name: m[1]!, attrs: {}, children: [], text: '' };
    const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    const rest = body.slice(m[0].length);
    while ((a = re.exec(rest))) el.attrs[a[1]!] = decodeEntities(a[3] ?? a[4] ?? '');
    stack[stack.length - 1]!.children.push(el);
    if (!selfClose) {
      stack.push(el);
      texts.push([]);
    }
  }
  while (stack.length > 1) {
    const el = stack.pop()!;
    el.text = joinText(texts.pop()!);
  }
  return root;
}

function findTagEnd(src: string, lt: number): number {
  let q: string | null = null;
  for (let j = lt + 1; j < src.length; j++) {
    const c = src[j];
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === '>') return j;
  }
  return src.length;
}

function joinText(parts: string[]): string {
  return parts.map((p) => (p.startsWith('\u0000CDATA') ? p.slice(6) : decodeEntities(p))).join('').trim();
}

export function serializeXml(e: XElement): string {
  const attrs = Object.entries(e.attrs).map(([k, v]) => ` ${k}="${esc(v, true)}"`).join('');
  if (!e.children.length && !e.text) return `<${e.name}${attrs}/>`;
  return `<${e.name}${attrs}>${esc(e.text)}${e.children.map(serializeXml).join('')}</${e.name}>`;
}

/** local name without namespace prefix */
export function local(name: string): string {
  const i = name.indexOf(':');
  return i < 0 ? name : name.slice(i + 1);
}

export function child(e: XElement, lname: string): XElement | undefined {
  return e.children.find((c) => local(c.name) === lname);
}

export function childrenNamed(e: XElement, lname: string): XElement[] {
  return e.children.filter((c) => local(c.name) === lname);
}

export function* walk(e: XElement): Generator<XElement> {
  yield e;
  for (const c of e.children) yield* walk(c);
}
