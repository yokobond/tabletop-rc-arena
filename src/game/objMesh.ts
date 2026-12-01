/**
 * Wavefront OBJ files made into garage parts, with their colors and pictures. The OBJ gives the
 * corners and faces, a color for a corner (`v x y z r g b`) and a place on a picture (`vt`); its
 * materials (`usemtl`, in an MTL file) give a color (`Kd`) or a picture (`map_Kd`). Reading the
 * pictures is the page's work (`runtime/modelFiles.ts`): here they are already one picture (an
 * atlas) and each material says where on it its own picture is.
 */
import { cluster, isBinary, MAX_STL_TRIANGLES, readStl, StlError, WELD_CELLS, type SourceMesh } from './stlMesh';

type Rgb = [number, number, number];

/** What an OBJ file holds, as loose triangles (three corners each). */
export interface ObjData {
  /** The MTL files it names. */
  mtllibs: string[];
  /** The materials its faces name, in the order they are first named. */
  materials: string[];
  /** Corner places, Y up (as OBJ files have it). */
  pos: Float32Array;
  /** A place on a picture for each corner, NaN where it has none. */
  uv: Float32Array;
  /** A color for each corner (rgb 0 to 1), NaN where it has none. */
  col: Float32Array;
  /** The material of each corner (in `materials`), -1 for none. */
  mat: Int32Array;
}

/** A material from an MTL file. */
export interface ObjMaterial {
  /** Its color, `Kd` (rgb 0 to 1). */
  color: Rgb | null;
  /** The picture it names, `map_Kd`, as written (a path). */
  picture: string | null;
}

/** How a material looks in the part: a color, or a place in the one picture. */
export interface MaterialLook {
  color: Rgb | null;
  /** Where its picture is in the atlas (u, v from the bottom left; w, h), or null for no picture. */
  tile: { u: number; v: number; w: number; h: number } | null;
}

/** The color of a face with no color of its own, among faces that have one: light gray. */
const NO_COLOR: Rgb = [0.8, 0.8, 0.8];

const isWord = (line: string, word: string) => line.startsWith(word) && (line.length === word.length || line[word.length] === ' ' || line[word.length] === '\t');
const rest = (line: string, word: string) => line.slice(word.length).trim();

/** The last part of a path written with / or \. */
export const baseName = (path: string) => path.split(/[\\/]/).pop()!.trim();

/** Reads the OBJ text. Faces with more than three corners are cut into fans of triangles. */
export function parseObj(text: string): ObjData {
  if (!/^[ \t]*v[ \t]/m.test(text) || !/^[ \t]*f[ \t]/m.test(text)) throw new StlError('unreadable');
  const verts: number[] = [];
  const vcols: number[] = [];
  const uvs: number[] = [];
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const mat: number[] = [];
  const mtllibs: string[] = [];
  const materials: string[] = [];
  const matIds = new Map<string, number>();
  let current = -1;
  let colored = false;
  const ref = (word: string | undefined, count: number) => {
    const n = parseInt(word ?? '', 10);
    if (!Number.isFinite(n) || n === 0) return -1;
    const i = n > 0 ? n - 1 : count + n;
    return i >= 0 && i < count ? i : -1;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (isWord(line, 'v')) {
      const n = rest(line, 'v').split(/\s+/).map(Number);
      // A corner that cannot be read still keeps its place in the count, so later faces point right.
      verts.push(n[0], n[1], n[2]);
      const rgb = n.length >= 6 && n.slice(3, 6).every(Number.isFinite);
      if (rgb) colored = true;
      // Some files write colors 0 to 255.
      const s = rgb && n.slice(3, 6).some((c) => c > 1) ? 1 / 255 : 1;
      vcols.push(...(rgb ? n.slice(3, 6).map((c) => Math.max(0, Math.min(1, c * s))) : [NaN, NaN, NaN]));
    } else if (isWord(line, 'vt')) {
      const n = rest(line, 'vt').split(/\s+/).map(Number);
      uvs.push(n[0], Number.isFinite(n[1]) ? n[1] : 0);
    } else if (isWord(line, 'usemtl')) {
      const name = rest(line, 'usemtl');
      let id = matIds.get(name);
      if (id === undefined) {
        id = materials.length;
        matIds.set(name, id);
        materials.push(name);
      }
      current = id;
    } else if (isWord(line, 'mtllib')) {
      // Names may hold spaces; several are split on spaces before ".mtl".
      for (const name of rest(line, 'mtllib').split(/(?<=\.mtl)\s+/i)) if (name && !mtllibs.includes(name)) mtllibs.push(name);
    } else if (isWord(line, 'f')) {
      const corners = rest(line, 'f')
        .split(/\s+/)
        .map((word) => {
          const [v, t] = word.split('/');
          return { v: ref(v, verts.length / 3), t: t ? ref(t, uvs.length / 2) : -1 };
        });
      if (corners.length < 3 || corners.some((c) => c.v < 0)) continue;
      for (let k = 1; k + 1 < corners.length; k++) {
        const tri = [corners[0], corners[k], corners[k + 1]];
        if (!tri.every((c) => [0, 1, 2].every((i) => Number.isFinite(verts[c.v * 3 + i])))) continue;
        for (const c of tri) {
          pos.push(verts[c.v * 3], verts[c.v * 3 + 1], verts[c.v * 3 + 2]);
          const hasUv = c.t >= 0 && Number.isFinite(uvs[c.t * 2]);
          uv.push(hasUv ? uvs[c.t * 2] : NaN, hasUv ? uvs[c.t * 2 + 1] : NaN);
          col.push(vcols[c.v * 3], vcols[c.v * 3 + 1], vcols[c.v * 3 + 2]);
          mat.push(current);
        }
      }
      if (pos.length / 9 > MAX_STL_TRIANGLES) throw new StlError('too-big');
    }
  }
  if (pos.length < 9) throw new StlError('empty');
  return {
    mtllibs,
    materials,
    pos: new Float32Array(pos),
    uv: new Float32Array(uv),
    col: colored ? new Float32Array(col) : new Float32Array(col.length).fill(NaN),
    mat: Int32Array.from(mat),
  };
}

/** Skips a picture option's numbers (`-s 1 1 1`, `-bm 0.5`, `-clamp on`). */
function pictureName(words: string[]) {
  let i = 0;
  while (i < words.length - 1 && words[i].startsWith('-')) {
    i++;
    if (words[i - 1] === '-clamp' || words[i - 1] === '-blendu' || words[i - 1] === '-blendv' || words[i - 1] === '-imfchan' || words[i - 1] === '-type') {
      i++;
      continue;
    }
    while (i < words.length - 1 && words[i] !== '' && Number.isFinite(Number(words[i]))) i++;
  }
  return words.slice(i).join(' ').trim() || null;
}

/** Reads an MTL file: each material's color (`Kd`) and picture (`map_Kd`). */
export function parseMtl(text: string): Map<string, ObjMaterial> {
  const out = new Map<string, ObjMaterial>();
  let current: ObjMaterial | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (isWord(line, 'newmtl')) {
      current = { color: null, picture: null };
      out.set(rest(line, 'newmtl'), current);
    } else if (current && isWord(line, 'Kd')) {
      const n = rest(line, 'Kd').split(/\s+/).map(Number);
      if (n.length >= 3 && n.slice(0, 3).every(Number.isFinite)) current.color = n.slice(0, 3).map((c) => Math.max(0, Math.min(1, c))) as Rgb;
    } else if (current && isWord(line, 'map_Kd')) {
      current.picture = pictureName(rest(line, 'map_Kd').split(/\s+/));
    }
  }
  return out;
}

/** Numbers each vertex by the connected patch of surface it is on (vertices of one triangle are on one). */
function islands(mesh: SourceMesh): Uint32Array {
  const nv = mesh.pos.length / 3;
  const parent = Uint32Array.from({ length: nv }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const join = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let t = 0; t < mesh.idx.length; t += 3) {
    join(mesh.idx[t], mesh.idx[t + 1]);
    join(mesh.idx[t + 1], mesh.idx[t + 2]);
  }
  const ids = new Map<number, number>();
  const out = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) {
    const root = find(v);
    let id = ids.get(root);
    if (id === undefined) {
      id = ids.size;
      ids.set(root, id);
    }
    out[v] = id;
  }
  return out;
}

/**
 * The OBJ as a welded mesh with its colors and places on the atlas. `looks` says how each of its
 * materials looks (in `data.materials` order); `white` is a place on the atlas that is white, for
 * the faces with no picture when others have one. Without looks, only the corners' own colors are used.
 */
export function buildObjMesh(data: ObjData, looks: (MaterialLook | null)[] = [], white: [number, number] = [0, 0]): SourceMesh {
  const n = data.pos.length / 3;
  const lookOf = (c: number) => (data.mat[c] >= 0 ? looks[data.mat[c]] ?? null : null);
  const ownColor = (c: number) => Number.isFinite(data.col[c * 3]);
  let anyColor = false;
  let anyPicture = false;
  for (let c = 0; c < n; c++) {
    const look = lookOf(c);
    if (look?.tile && Number.isFinite(data.uv[c * 2])) anyPicture = true;
    else if (ownColor(c) || look?.color) anyColor = true;
  }
  const col = anyColor || anyPicture ? new Float32Array(n * 3) : undefined;
  const uv = anyPicture ? new Float32Array(n * 2) : undefined;
  const grp = new Uint32Array(n);
  const keys = new Map<number, number>();
  for (let t = 0; t < n; t += 3) {
    const look = lookOf(t);
    const pictured = !!(anyPicture && look?.tile && [0, 1, 2].every((k) => Number.isFinite(data.uv[(t + k) * 2])));
    // A picture repeats outside 0 to 1: the triangle is moved back by whole pictures, and what is still outside is held at the edge.
    const shift = pictured ? [0, 1].map((k) => Math.floor(Math.min(...[0, 1, 2].map((i) => data.uv[(t + i) * 2 + k])))) : [0, 0];
    for (let c = t; c < t + 3; c++) {
      if (col) {
        const rgb: Rgb = pictured ? [1, 1, 1] : ownColor(c) ? [data.col[c * 3], data.col[c * 3 + 1], data.col[c * 3 + 2]] : (look?.color ?? NO_COLOR);
        col.set(rgb, c * 3);
      }
      let qu = 0;
      let qv = 0;
      if (uv) {
        let u = white[0];
        let v = white[1];
        if (pictured) {
          const tile = look!.tile!;
          u = tile.u + Math.max(0, Math.min(1, data.uv[c * 2] - shift[0])) * tile.w;
          v = tile.v + Math.max(0, Math.min(1, data.uv[c * 2 + 1] - shift[1])) * tile.h;
        }
        uv[c * 2] = u;
        uv[c * 2 + 1] = v;
        qu = Math.round(u * 65535);
        qv = Math.round(v * 65535);
      }
      // Corners are welded only with corners of the same material, color and place on the picture.
      const key = (data.mat[c] + 1) * 4294967296 + qu * 65536 + qv;
      let id = keys.get(key);
      if (id === undefined) {
        id = keys.size;
        keys.set(key, id);
      }
      if (col && ownColor(c)) {
        const rgb = [0, 1, 2].reduce((n, k) => n * 256 + Math.round(col[c * 3 + k] * 255), 0);
        const colorKey = -(id * 16777216 + rgb) - 1;
        let cid = keys.get(colorKey);
        if (cid === undefined) {
          cid = keys.size;
          keys.set(colorKey, cid);
        }
        id = cid;
      }
      grp[c] = id;
    }
  }
  if (!col) return cluster({ pos: data.pos, idx: null }, WELD_CELLS);
  const welded = cluster({ pos: data.pos, idx: null, col, uv, grp }, WELD_CELLS);
  // Thinning later keeps each patch of the picture (or each color) to itself.
  return { ...welded, grp: islands(welded) };
}

/** The OBJ file's mesh with only the colors its corners carry (no MTL file, no pictures). */
export function readObj(buf: ArrayBuffer): SourceMesh {
  return buildObjMesh(parseObj(new TextDecoder().decode(buf)));
}

/** Whether a file looks like OBJ rather than STL, by its name first and then by what is in it. */
export function isObjFile(name: string, buf: ArrayBuffer): boolean {
  if (/\.obj$/i.test(name)) return true;
  if (/\.stl$/i.test(name) || isBinary(buf)) return false;
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 4096)));
  return !/^\s*solid/.test(head) && /^[ \t]*v[ \t]/m.test(head);
}

/** A mesh file (STL, or OBJ with its corners' own colors) read into a welded mesh, Y up. */
export function readMeshFile(name: string, buf: ArrayBuffer): SourceMesh {
  return isObjFile(name, buf) ? readObj(buf) : readStl(buf);
}
