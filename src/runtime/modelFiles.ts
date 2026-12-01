/**
 * The files a player picks to make a part from: an STL file, or an OBJ file with its MTL file and
 * pictures (picked together, or in one zip). The pictures the materials name are put side by side
 * on one picture (an atlas) and made small enough to travel with the part.
 */
import { baseName, buildObjMesh, parseMtl, parseObj, type MaterialLook, type ObjMaterial } from '../game/objMesh';
import { MAX_TEXTURE_BYTES, readStl, StlError, type SourceMesh } from '../game/stlMesh';
import { isZip, readZip } from './zip';

/** Bigger files are not even opened. */
export const MAX_FILE_BYTES = 160 * 1024 * 1024;

interface Picked {
  name: string;
  blob: Blob;
}

export interface ModelRead {
  /** The model file's name, without .stl or .obj. */
  name: string;
  mesh: SourceMesh;
  /** Files the OBJ names that were not picked, or pictures that could not be read. */
  missing: string[];
}

const ext = (name: string) => name.toLowerCase().split('.').pop() ?? '';
const MODEL = /\.(obj|stl)$/i;
const USEFUL = /\.(obj|stl|mtl|png|jpe?g|webp|gif|bmp)$/i;

/** The picked files, with the files inside any zip among them. */
async function unpack(files: File[]): Promise<Picked[]> {
  const out: Picked[] = [];
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) throw new StlError('too-big');
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (ext(file.name) === 'zip' || isZip(head)) {
      const entries = await readZip(await file.arrayBuffer(), (name) => USEFUL.test(name) && !baseName(name).startsWith('.'));
      for (const e of entries) out.push({ name: e.name, blob: new Blob([e.data as BlobPart]) });
    } else {
      out.push({ name: file.name, blob: file });
    }
  }
  return out;
}

/** The picked file a path in the OBJ or MTL file means: by its name, without its folders or case. */
function findFile(files: Picked[], path: string) {
  const want = baseName(path).toLowerCase();
  return files.find((f) => baseName(f.name).toLowerCase() === want);
}

const SIDES = [512, 256, 128];
const QUALITIES = [0.85, 0.7, 0.5];
/** A strip of white under the pictures, for the faces with a color but no picture. */
const WHITE_STRIP = 8;

/** The pictures side by side on one, as JPEG, and where each one is on it. */
async function makeAtlas(images: ImageBitmap[]) {
  const cols = Math.ceil(Math.sqrt(images.length));
  const rows = Math.ceil(images.length / cols);
  for (const side of SIDES) {
    const tile = Math.floor(side / cols);
    const width = tile * cols;
    const height = tile * rows + WHITE_STRIP;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, width, height);
    const tiles: MaterialLook['tile'][] = images.map((image, i) => {
      const x = (i % cols) * tile;
      const y = Math.floor(i / cols) * tile;
      g.drawImage(image, x, y, tile, tile);
      // Half a pixel in from the edge, so the next picture never bleeds in. V counts from the bottom.
      return { u: (x + 0.5) / width, v: 1 - (y + tile - 0.5) / height, w: (tile - 1) / width, h: (tile - 1) / height };
    });
    const white: [number, number] = [0.5, WHITE_STRIP / 2 / height];
    for (const quality of QUALITIES) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= MAX_TEXTURE_BYTES) return { bytes: new Uint8Array(await blob.arrayBuffer()), tiles, white };
    }
  }
  return null;
}

/** Reads the picked files into a mesh with its colors and picture. */
export async function readModelFiles(picked: File[]): Promise<ModelRead> {
  const files = await unpack(picked);
  const model = files.find((f) => /\.obj$/i.test(f.name)) ?? files.find((f) => /\.stl$/i.test(f.name)) ?? (files.length === 1 ? files[0] : null);
  if (!model) throw new StlError('unreadable');
  const name = baseName(model.name).replace(MODEL, '');
  const buf = await model.blob.arrayBuffer();
  const text = /\.stl$/i.test(model.name) ? null : new TextDecoder().decode(buf);
  const isObj = text !== null && (/\.obj$/i.test(model.name) || (!/^\s*solid/.test(text.slice(0, 512)) && /^[ \t]*v[ \t]/m.test(text)));
  if (!isObj) return { name, mesh: readStl(buf), missing: [] };

  const data = parseObj(text);
  const missing: string[] = [];
  // The MTL files it names, or any MTL file picked with it.
  const materials = new Map<string, ObjMaterial>();
  const mtls = data.mtllibs.map((lib) => findFile(files, lib) ?? (missing.push(baseName(lib)), null)).filter((f): f is Picked => !!f);
  if (data.mtllibs.length === 0) mtls.push(...files.filter((f) => ext(f.name) === 'mtl'));
  for (const f of mtls) for (const [k, v] of parseMtl(await f.blob.text())) if (!materials.has(k)) materials.set(k, v);

  // The pictures of the materials its faces use, each read once.
  const images: ImageBitmap[] = [];
  const imageOf = new Map<string, number>();
  const looks: (MaterialLook | null)[] = [];
  const pictureOf: (number | null)[] = [];
  for (const matName of data.materials) {
    const m = materials.get(matName);
    let index: number | null = null;
    if (m?.picture) {
      const key = baseName(m.picture).toLowerCase();
      if (imageOf.has(key)) index = imageOf.get(key)!;
      else {
        const file = findFile(files, m.picture);
        if (file) {
          try {
            images.push(await createImageBitmap(file.blob));
            index = images.length - 1;
          } catch {
            if (!missing.includes(baseName(m.picture))) missing.push(baseName(m.picture));
          }
        } else if (!missing.includes(baseName(m.picture))) missing.push(baseName(m.picture));
        if (index !== null) imageOf.set(key, index);
      }
    }
    pictureOf.push(index);
    looks.push(m ? { color: m.color, tile: null } : null);
  }
  let white: [number, number] = [0, 0];
  let texture: Uint8Array | undefined;
  if (images.length) {
    const atlas = await makeAtlas(images);
    images.forEach((image) => image.close());
    if (atlas) {
      texture = atlas.bytes;
      white = atlas.white;
      pictureOf.forEach((i, k) => {
        if (i !== null && looks[k]) looks[k]!.tile = atlas.tiles[i];
      });
    }
  }
  const mesh = buildObjMesh(data, looks, white);
  if (texture && mesh.uv) mesh.texture = texture;
  return { name, mesh, missing };
}
