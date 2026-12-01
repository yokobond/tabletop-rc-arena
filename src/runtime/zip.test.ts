import { describe, expect, it } from 'vitest';
import { isZip, readZip } from './zip';

async function deflate(data: Uint8Array) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A zip of the files, the first stored and the rest deflated. */
async function makeZip(files: [string, string][]) {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [i, [name, text]] of files.entries()) {
    const raw = enc.encode(text);
    const nameBytes = enc.encode(name);
    const method = i === 0 ? 0 : 8;
    const data = method ? await deflate(raw) : raw;
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(6, 0x800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(8, 0x800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const dirSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const all = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

describe('reading zip files', () => {
  it('reads stored and deflated files, and only those wanted', async () => {
    const zip = await makeZip([
      ['model/かお.obj', 'v 0 0 0\n'.repeat(50)],
      ['model/かお.mtl', 'newmtl a\nKd 1 0 0\n'],
      ['readme.txt', 'hello'],
    ]);
    expect(isZip(zip)).toBe(true);
    const entries = await readZip(zip.buffer, (name) => !name.endsWith('.txt'));
    expect(entries.map((e) => e.name)).toEqual(['model/かお.obj', 'model/かお.mtl']);
    expect(new TextDecoder().decode(entries[0].data)).toBe('v 0 0 0\n'.repeat(50));
    expect(new TextDecoder().decode(entries[1].data)).toBe('newmtl a\nKd 1 0 0\n');
  });

  it('refuses what is not a zip', async () => {
    await expect(readZip(new TextEncoder().encode('hello').buffer as ArrayBuffer)).rejects.toThrow();
  });
});
