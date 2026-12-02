/**
 * The files a player picks to make a part from: an STL file, a 3MF file, or an OBJ file with its
 * MTL file and pictures (picked together, or in one zip). The pictures the materials name are put side by side
 * on one picture (an atlas) and made small enough to travel with the part.
 */
import { baseName, buildObjMesh, parseMtl, parseObj, type MaterialLook, type ObjData, type ObjMaterial } from '../game/objMesh';
import { MAX_TEXTURE_BYTES, readStl, StlError, type SourceMesh } from '../game/stlMesh';
import { is3mf, read3mf } from '../game/threeMfMesh';
import { isZip, readZip, type ZipEntry } from './zip';

/** Bigger files are not even opened. */
export const MAX_FILE_BYTES = 160 * 1024 * 1024;

interface Picked {
  name: string;
  blob: Blob;
}

export interface ModelRead {
  /** The model file's name, without .stl, .obj or .3mf. */
  name: string;
  mesh: SourceMesh;
  /** Files the OBJ names that were not picked, or pictures that could not be read. */
  missing: string[];
}

const ext = (name: string) => name.toLowerCase().split('.').pop() ?? '';
const MODEL = /\.(obj|stl|3mf)$/i;
const USEFUL = /\.(obj|stl|3mf|mtl|png|jpe?g|webp|gif|bmp)$/i;

/** The picked files, with the files inside any zip among them. */
async function unpack(files: File[]): Promise<Picked[]> {
  const out: Picked[] = [];
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) throw new StlError('too-big');
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    // A 3MF file is a zip too, but it is read as one model.
    if (ext(file.name) === '3mf') out.push({ name: file.name, blob: file });
    else if (ext(file.name) === 'zip' || isZip(head)) {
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
  const model =
    files.find((f) => /\.obj$/i.test(f.name)) ?? files.find((f) => /\.3mf$/i.test(f.name)) ?? files.find((f) => /\.stl$/i.test(f.name)) ?? (files.length === 1 ? files[0] : null);
  if (!model) throw new StlError('unreadable');
  const name = baseName(model.name).replace(MODEL, '');
  const buf = await model.blob.arrayBuffer();
  if (/\.3mf$/i.test(model.name) || isZip(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)))) return { name, ...(await read3mfFile(buf)) };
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
  const { mesh } = await withPictures(data, looks, pictureOf, images);
  return { name, mesh, missing };
}

/**
 * The mesh of OBJ data whose materials look like `looks`, with the pictures (`images`, the one each
 * material uses in `pictureOf`) put on one atlas. The images are closed.
 */
async function withPictures(data: ObjData, looks: (MaterialLook | null)[], pictureOf: (number | null)[], images: ImageBitmap[]) {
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
  return { mesh };
}

/** A 3MF file (a zip with the model as XML) read into a mesh with its colors and pictures. */
async function read3mfFile(buf: ArrayBuffer): Promise<{ mesh: SourceMesh; missing: string[] }> {
  let entries: ZipEntry[];
  try {
    entries = await readZip(buf, (name) => /\.(model|rels|png|jpe?g)$/i.test(name));
  } catch {
    throw new StlError('unreadable');
  }
  if (!is3mf(entries)) throw new StlError('unreadable');
  const { data, pictures } = read3mf(entries);
  const missing: string[] = [];
  const images: ImageBitmap[] = [];
  const looks: (MaterialLook | null)[] = [];
  const pictureOf: (number | null)[] = [];
  for (const picture of pictures) {
    let index: number | null = null;
    if (picture.bytes) {
      try {
        images.push(await createImageBitmap(new Blob([picture.bytes as BlobPart])));
        index = images.length - 1;
      } catch {
        // Read as missing below.
      }
    }
    if (index === null) missing.push(picture.path);
    pictureOf.push(index);
    looks.push({ color: null, tile: null });
  }
  return { ...(await withPictures(data, looks, pictureOf, images)), missing };
}
