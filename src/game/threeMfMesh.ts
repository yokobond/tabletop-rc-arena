/**
 * 3MF files made into garage parts, with their colors and pictures. A 3MF file is a zip with the
 * model as XML (`3D/3dmodel.model`): objects with corners and triangles, or made of other objects
 * (components), placed by the build items. Colors come from base materials (`displaycolor`) and
 * color groups; pictures from texture groups (a place on a picture for each corner). Objects kept
 * in other model files of the zip (as slicers write them, `p:path`) are read too.
 *
 * What is read is handed on as OBJ data (`objMesh.ts`), Y up and in millimeters, so that the
 * welding, colors and the picture atlas work as they do for OBJ files. Each picture is one
 * material, in `materials` order.
 */
import type { ObjData } from './objMesh';
import { MAX_STL_TRIANGLES, StlError } from './stlMesh';
import type { ZipEntry } from '../runtime/zip';

type Rgb = [number, number, number];
/** A 3 × 4 placement (row vectors, as 3MF writes it): x' = x·m00 + y·m10 + z·m20 + m30. */
type Mat = number[];

/** What a picture of the 3MF file is: its path in the zip and its bytes, null when it is not there. */
export interface ThreeMfPicture {
  path: string;
  bytes: Uint8Array | null;
}

export interface ThreeMfRead {
  data: ObjData;
  /** The pictures, one for each material of `data` (in the same order). */
  pictures: ThreeMfPicture[];
}

/** How long each unit is in millimeters. */
const UNITS: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

const IDENTITY: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

type Group = { kind: 'color'; colors: Rgb[] } | { kind: 'tex'; texid: string; uv: number[] };

interface Component {
  objectid: string;
  /** The model file it is in, when not this one. */
  path: string | null;
  transform: Mat;
}

interface Obj {
  type: string;
  pid: string | null;
  pindex: number;
  verts: number[];
  /** v1 v2 v3 for each triangle. */
  tris: number[];
  /** pid p1 p2 p3 for each triangle: pid -1 for none, p2 and p3 -1 when not written. */
  props: (string | null)[];
  pidx: number[];
  components: Component[];
}

interface ModelFile {
  unit: number;
  objects: Map<string, Obj>;
  groups: Map<string, Group>;
  /** Texture id → the picture's path. */
  textures: Map<string, string>;
  build: Component[];
}

/** The name without its namespace prefix (`m:color` → `color`). */
const local = (name: string) => name.slice(name.indexOf(':') + 1);

const ATTR = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

function attrs(text: string): Map<string, string> {
  const out = new Map<string, string>();
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(text); m; m = ATTR.exec(text)) {
    const value = m[3] ?? m[4] ?? '';
    out.set(m[1], value);
    // Namespaced names are also kept without their prefix, unless that name is taken.
    const short = local(m[1]);
    if (short !== m[1] && !out.has(short)) out.set(short, value);
  }
  return out;
}

const num = (s: string | undefined, fallback = NaN) => {
  if (s === undefined || s.trim() === '') return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
};

function readTransform(s: string | undefined): Mat {
  if (!s) return IDENTITY;
  const n = s.trim().split(/\s+/).map(Number);
  return n.length === 12 && n.every(Number.isFinite) ? n : IDENTITY;
}

/** `a` then `b`: the placement that does `a` first. */
function then(a: Mat, b: Mat): Mat {
  const out = new Array<number>(12);
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 3; c++) {
      let v = r === 3 ? b[9 + c] : 0;
      for (let k = 0; k < 3; k++) v += a[r * 3 + k] * b[k * 3 + c];
      out[r * 3 + c] = v;
    }
  return out;
}

const det = (m: Mat) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);

/** `#RRGGBB` or `#RRGGBBAA`, as rgb 0 to 1. */
function readColor(s: string | undefined): Rgb | null {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s?.trim() ?? '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const TAG = /<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

/** Reads one model file of the zip. */
function parseModel(text: string): ModelFile {
  const file: ModelFile = { unit: 1, objects: new Map(), groups: new Map(), textures: new Map(), build: [] };
  let obj: Obj | null = null;
  let group: Group | null = null;
  let inBuild = false;
  let triangles = 0;
  TAG.lastIndex = 0;
  for (let m = TAG.exec(text); m; m = TAG.exec(text)) {
    const closing = m[1] === '/';
    const name = local(m[2]);
    if (closing) {
      if (name === 'object') obj = null;
      else if (name === 'basematerials' || name === 'colorgroup' || name === 'texture2dgroup') group = null;
      else if (name === 'build') inBuild = false;
      continue;
    }
    if (name === 'vertex' && obj) {
      // The attributes are read by hand here: big files have millions of these.
      const a = m[3];
      obj.verts.push(num(/\bx\s*=\s*["']([^"']*)/.exec(a)?.[1]), num(/\by\s*=\s*["']([^"']*)/.exec(a)?.[1]), num(/\bz\s*=\s*["']([^"']*)/.exec(a)?.[1]));
      continue;
    }
    const a = attrs(m[3]);
    if (name === 'triangle' && obj) {
      obj.tris.push(num(a.get('v1'), -1), num(a.get('v2'), -1), num(a.get('v3'), -1));
      obj.props.push(a.get('pid') ?? null);
      obj.pidx.push(num(a.get('p1'), -1), num(a.get('p2'), -1), num(a.get('p3'), -1));
      if (++triangles > MAX_STL_TRIANGLES) throw new StlError('too-big');
    } else if (name === 'model') {
      file.unit = UNITS[a.get('unit') ?? 'millimeter'] ?? 1;
    } else if (name === 'object') {
      obj = { type: a.get('type') ?? 'model', pid: a.get('pid') ?? null, pindex: num(a.get('pindex'), 0), verts: [], tris: [], props: [], pidx: [], components: [] };
      file.objects.set(a.get('id') ?? '', obj);
      if (m[4] === '/') obj = null;
    } else if (name === 'component' && obj) {
      obj.components.push({ objectid: a.get('objectid') ?? '', path: a.get('path') ?? null, transform: readTransform(a.get('transform')) });
    } else if (name === 'item' && inBuild) {
      file.build.push({ objectid: a.get('objectid') ?? '', path: a.get('path') ?? null, transform: readTransform(a.get('transform')) });
    } else if (name === 'build') {
      inBuild = m[4] !== '/';
    } else if (name === 'basematerials' || name === 'colorgroup') {
      group = { kind: 'color', colors: [] };
      file.groups.set(a.get('id') ?? '', group);
      if (m[4] === '/') group = null;
    } else if (name === 'base' && group?.kind === 'color') {
      group.colors.push(readColor(a.get('displaycolor')) ?? [0.8, 0.8, 0.8]);
    } else if (name === 'color' && group?.kind === 'color') {
      group.colors.push(readColor(a.get('color')) ?? [0.8, 0.8, 0.8]);
    } else if (name === 'texture2dgroup') {
      group = { kind: 'tex', texid: a.get('texid') ?? '', uv: [] };
      file.groups.set(a.get('id') ?? '', group);
      if (m[4] === '/') group = null;
    } else if (name === 'tex2coord' && group?.kind === 'tex') {
      group.uv.push(num(a.get('u'), 0), num(a.get('v'), 0));
    } else if (name === 'texture2d') {
      const path = a.get('path');
      if (path) file.textures.set(a.get('id') ?? '', path);
    }
  }
  return file;
}

/** A path in the zip as it is looked up: no leading slash, any case. */
const key = (path: string) => path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

/** The path of the main model file, from the package's relationships, or where it usually is. */
function rootPath(entries: Map<string, ZipEntry>): string | null {
  const rels = entries.get('_rels/.rels');
  if (rels) {
    const text = new TextDecoder().decode(rels.data);
    for (const m of text.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)) {
      const a = attrs(m[1]);
      if (/3dmodel$/i.test(a.get('Type') ?? '') && a.get('Target') && entries.has(key(a.get('Target')!))) return key(a.get('Target')!);
    }
  }
  if (entries.has('3d/3dmodel.model')) return '3d/3dmodel.model';
  return [...entries.keys()].find((k) => k.endsWith('.model')) ?? null;
}

/** Whether the entries of a zip are a 3MF package. */
export function is3mf(entries: ZipEntry[]): boolean {
  return entries.some((e) => /(^|\/)3d\/[^/]*\.model$/i.test(e.name.replace(/^\/+/, '')));
}

/** Reads the 3MF package (the files in its zip) as OBJ data with its pictures. */
export function read3mf(zip: ZipEntry[]): ThreeMfRead {
  const entries = new Map(zip.map((e) => [key(e.name), e]));
  const root = rootPath(entries);
  if (!root) throw new StlError('unreadable');
  const files = new Map<string, ModelFile | null>();
  const fileAt = (path: string): ModelFile | null => {
    if (!files.has(path)) {
      const entry = entries.get(path);
      files.set(path, entry ? parseModel(new TextDecoder().decode(entry.data)) : null);
    }
    return files.get(path) ?? null;
  };
  const main = fileAt(root);
  if (!main) throw new StlError('unreadable');

  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const mat: number[] = [];
  const pictures: ThreeMfPicture[] = [];
  const pictureIds = new Map<string, number>();
  let colored = false;

  const pictureOf = (file: ModelFile, texid: string): number => {
    const path = file.textures.get(texid);
    if (!path) return -1;
    const k = key(path);
    let id = pictureIds.get(k);
    if (id === undefined) {
      id = pictures.length;
      pictureIds.set(k, id);
      pictures.push({ path: path.split('/').pop() ?? path, bytes: entries.get(k)?.data ?? null });
    }
    return id;
  };

  const emit = (file: ModelFile, obj: Obj, m: Mat) => {
    const flip = det(m) < 0;
    const { verts } = obj;
    const nv = verts.length / 3;
    for (let t = 0; t < obj.tris.length; t += 3) {
      const corners = flip ? [0, 2, 1] : [0, 1, 2];
      const vs = corners.map((k) => obj.tris[t + k]);
      if (vs.some((v) => !(v >= 0 && v < nv && Number.isInteger(v)))) continue;
      if (vs.some((v) => !Number.isFinite(verts[v * 3]) || !Number.isFinite(verts[v * 3 + 1]) || !Number.isFinite(verts[v * 3 + 2]))) continue;
      const own = obj.props[t / 3];
      const pid = own ?? obj.pid;
      const group = pid !== null ? file.groups.get(pid) : undefined;
      const p1 = own !== null ? obj.pidx[t] : obj.pindex;
      const ps = own !== null ? [p1, obj.pidx[t + 1] >= 0 ? obj.pidx[t + 1] : p1, obj.pidx[t + 2] >= 0 ? obj.pidx[t + 2] : p1] : [p1, p1, p1];
      const picture = group?.kind === 'tex' ? pictureOf(file, group.texid) : -1;
      for (let i = 0; i < 3; i++) {
        const v = vs[i];
        const x = verts[v * 3];
        const y = verts[v * 3 + 1];
        const z = verts[v * 3 + 2];
        const wx = (x * m[0] + y * m[3] + z * m[6] + m[9]) * main.unit;
        const wy = (x * m[1] + y * m[4] + z * m[7] + m[10]) * main.unit;
        const wz = (x * m[2] + y * m[5] + z * m[8] + m[11]) * main.unit;
        // Z up in the file becomes Y up here: (x, y, z) → (x, z, −y).
        pos.push(wx, wz, -wy);
        const p = ps[corners[i]];
        const rgb = group?.kind === 'color' ? group.colors[p] : undefined;
        if (rgb) colored = true;
        col.push(...(rgb ?? [NaN, NaN, NaN]));
        const hasUv = group?.kind === 'tex' && picture >= 0 && p >= 0 && p * 2 + 1 < group.uv.length;
        uv.push(hasUv ? group.uv[p * 2] : NaN, hasUv ? group.uv[p * 2 + 1] : NaN);
        mat.push(hasUv ? picture : -1);
      }
      if (pos.length / 9 > MAX_STL_TRIANGLES) throw new StlError('too-big');
    }
  };

  const place = (file: ModelFile, c: Component, m: Mat, depth: number) => {
    if (depth > 16) return;
    const where = c.path ? fileAt(key(c.path)) : file;
    const obj = where?.objects.get(c.objectid);
    if (!where || !obj || obj.type === 'support' || obj.type === 'solidsupport') return;
    const placed = then(c.transform, m);
    if (obj.tris.length) emit(where, obj, placed);
    for (const sub of obj.components) place(where, sub, placed, depth + 1);
  };

  // Without build items, every object that is not a piece of another one is placed as it is.
  const pieces = new Set([...main.objects.values()].flatMap((o) => o.components.filter((c) => !c.path).map((c) => c.objectid)));
  const items = main.build.length ? main.build : [...main.objects.keys()].filter((id) => !pieces.has(id)).map((objectid) => ({ objectid, path: null, transform: IDENTITY }));
  for (const item of items) place(main, item, IDENTITY, 0);
  if (pos.length < 9) throw new StlError('empty');
  return {
    data: {
      mtllibs: [],
      materials: pictures.map((p) => p.path),
      pos: new Float32Array(pos),
      uv: new Float32Array(uv),
      col: colored ? new Float32Array(col) : new Float32Array(col.length).fill(NaN),
      mat: Int32Array.from(mat),
    },
    pictures,
  };
}
