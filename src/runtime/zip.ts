/**
 * The files in a zip file, so that an OBJ with its MTL file and pictures can be picked as one file
 * (as such models are usually handed out, and as a tablet picks most easily). Only stored and
 * deflated files are read; folders, encrypted files and anything too big are left out.
 */

export interface ZipEntry {
  /** The path in the zip. */
  name: string;
  data: Uint8Array;
}

/** Bigger files in a zip are left out rather than unpacked. */
const MAX_ENTRY_BYTES = 160 * 1024 * 1024;
const MAX_ENTRIES = 2000;

/** Whether the bytes start like a zip file. */
export const isZip = (bytes: Uint8Array) => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The files in the zip whose names `want` accepts (all of them by default). */
export async function readZip(buf: ArrayBuffer, want: (name: string) => boolean = () => true): Promise<ZipEntry[]> {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  // The end record is in the last 64 KB (its comment may be that long).
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('zip: no end record');
  const count = Math.min(view.getUint16(end + 10, true), MAX_ENTRIES);
  let at = view.getUint32(end + 16, true);
  const out: ZipEntry[] = [];
  const utf8 = new TextDecoder();
  for (let n = 0; n < count && at + 46 <= bytes.length; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    // Names are UTF-8 when bit 11 says so, and nearly always ASCII otherwise.
    const name = utf8.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    const usable = !name.endsWith('/') && !(flags & 1) && (method === 0 || method === 8) && size <= MAX_ENTRY_BYTES;
    if (!usable || !want(name) || local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + packed > bytes.length) continue;
    const raw = bytes.subarray(start, start + packed);
    try {
      const data = method === 0 ? raw.slice() : await inflate(raw);
      if (data.length === size) out.push({ name, data });
    } catch {
      // A broken entry is left out.
    }
  }
  return out;
}
