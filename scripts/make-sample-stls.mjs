/**
 * Sample STL files for trying the part maker (public/samples/): binary STL, millimeters, Z up as
 * 3D printers expect. Two samples are Wavefront OBJ (text, millimeters, Y up) with colors: a cone
 * with a color on each corner, and a dice with an MTL file and a picture, packed in a zip. One is
 * 3MF (millimeters, Z up) with a color for each part. Run from the repository root to make them again:
 *
 *   node scripts/make-sample-stls.mjs
 */
import { writeFileSync } from 'node:fs';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { join } from 'node:path';

const out = process.argv[2] ?? 'public/samples';
const TAU = Math.PI * 2;

function save(name, tris) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write(`sample ${name}`.padEnd(80, ' '), 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const at = 84 + i * 50;
    const [a, b, c] = t;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n) || 1;
    n.forEach((x, k) => buf.writeFloatLE(x / len, at + k * 4));
    t.flat().forEach((x, k) => buf.writeFloatLE(x, at + 12 + k * 4));
  });
  writeFileSync(join(out, name), buf);
  console.log(name, tris.length, 'triangles', buf.length, 'bytes');
}

/** Parts of triangles (Z up), each with its color, as a Wavefront OBJ: a color on each corner, Y up. */
function saveObj(name, parts) {
  const ids = new Map();
  const vs = [];
  const fs = [];
  for (const { tris, color } of parts) {
    const rgb = color.map((c) => c.toFixed(3)).join(' ');
    for (const t of tris) {
      const refs = t.map(([x, y, z]) => {
        const key = `${x.toFixed(4)} ${z.toFixed(4)} ${(-y).toFixed(4)} ${rgb}`;
        if (!ids.has(key)) {
          ids.set(key, ids.size + 1);
          vs.push(`v ${key}`);
        }
        return ids.get(key);
      });
      fs.push(`f ${refs.join(' ')}`);
    }
  }
  const text = `# sample ${name} (millimeters, Y up, a color on each corner)\no ${name.replace(/\.obj$/, '')}\n${vs.join('\n')}\n${fs.join('\n')}\n`;
  writeFileSync(join(out, name), text);
  console.log(name, fs.length, 'triangles', Buffer.byteLength(text), 'bytes');
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** An RGB picture (`px(x, y)` gives [r, g, b]) as PNG bytes. */
function png(width, height, px) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const [r, g, b] = px(x, y);
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The files packed in a zip (deflated, names in UTF-8). */
function saveZip(name, files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [file, data] of files) {
    const nameBytes = Buffer.from(file, 'utf8');
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...locals, dir, end]);
  writeFileSync(join(out, name), zip);
  console.log(name, files.length, 'files', zip.length, 'bytes');
}

/**
 * A dice 30 mm across: an OBJ (Y up) whose sides are places on one picture of the six faces
 * (3 × 2 squares), with its MTL file and the picture.
 */
function dice() {
  const T = 64;
  const pips = { 1: [[1, 1]], 2: [[0, 0], [2, 2]], 3: [[0, 0], [1, 1], [2, 2]], 4: [[0, 0], [2, 0], [0, 2], [2, 2]], 5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]], 6: [[0, 0], [2, 0], [0, 1], [2, 1], [0, 2], [2, 2]] };
  const picture = png(T * 3, T * 2, (x, y) => {
    const n = Math.floor(y / T) * 3 + Math.floor(x / T) + 1;
    const [lx, ly] = [x % T, y % T];
    if (lx < 3 || ly < 3 || lx > T - 4 || ly > T - 4) return [203, 213, 225];
    for (const [i, j] of pips[n]) if (Math.hypot(lx - (16 + i * 16), ly - (16 + j * 16)) < 6.5) return n === 1 ? [220, 38, 38] : [17, 24, 39];
    return [255, 250, 240];
  });
  const s = 15;
  // Each side: its four corners (counterclockwise from outside) and its number; opposite sides add up to 7.
  const sides = [
    [[[-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s]], 1],
    [[[s, -s, -s], [-s, -s, -s], [-s, s, -s], [s, s, -s]], 6],
    [[[s, -s, s], [s, -s, -s], [s, s, -s], [s, s, s]], 2],
    [[[-s, -s, -s], [-s, -s, s], [-s, s, s], [-s, s, -s]], 5],
    [[[-s, s, s], [s, s, s], [s, s, -s], [-s, s, -s]], 3],
    [[[-s, -s, -s], [s, -s, -s], [s, -s, s], [-s, -s, s]], 4],
  ];
  const vs = [];
  const vts = [];
  const fs = [];
  for (const [corners, n] of sides) {
    const col = (n - 1) % 3;
    const row = Math.floor((n - 1) / 3);
    // V counts from the bottom of the picture.
    const [u0, u1] = [col / 3, (col + 1) / 3];
    const [v1, v0] = [1 - row / 2, 1 - (row + 1) / 2];
    const base = vs.length;
    corners.forEach((p) => vs.push(`v ${p.join(' ')}`));
    [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].forEach(([u, v]) => vts.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`));
    fs.push(`f ${[1, 2, 3, 4].map((k) => `${base + k}/${base + k}`).join(' ')}`);
  }
  const obj = `# sample dice (millimeters, Y up)\nmtllib dice.mtl\no dice\n${vs.join('\n')}\n${vts.join('\n')}\nusemtl dice\n${fs.join('\n')}\n`;
  const mtl = 'newmtl dice\nKd 1 1 1\nmap_Kd textures/dice.png\n';
  saveZip('dice.zip', [
    ['dice/dice.obj', Buffer.from(obj)],
    ['dice/dice.mtl', Buffer.from(mtl)],
    ['dice/textures/dice.png', picture],
  ]);
}

/**
 * A 3MF file (a zip with the model as XML) of parts with a color each: one object for each part,
 * put together as components of one object, as slicers write them.
 */
function save3mf(name, parts) {
  const colors = parts.map((p) => `<base name="${p.name}" displaycolor="#${p.color.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}"/>`);
  const objects = parts.map((p, i) => {
    const ids = new Map();
    const vs = [];
    const ts = [];
    for (const tri of p.tris) {
      const corner = tri.map((pt) => {
        const key = pt.map((v) => v.toFixed(4)).join(' ');
        if (!ids.has(key)) {
          ids.set(key, ids.size);
          vs.push(`<vertex x="${pt[0].toFixed(4)}" y="${pt[1].toFixed(4)}" z="${pt[2].toFixed(4)}"/>`);
        }
        return ids.get(key);
      });
      if (new Set(corner).size === 3) ts.push(`<triangle v1="${corner[0]}" v2="${corner[1]}" v3="${corner[2]}"/>`);
    }
    return `<object id="${i + 2}" type="model" pid="1" pindex="${i}" name="${p.name}"><mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh></object>`;
  });
  const whole = parts.length + 2;
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="ja-JP" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<resources>
<basematerials id="1">${colors.join('')}</basematerials>
${objects.join('\n')}
<object id="${whole}" type="model" name="${name.replace(/\.3mf$/, '')}"><components>${parts.map((_, i) => `<component objectid="${i + 2}"/>`).join('')}</components></object>
</resources>
<build><item objectid="${whole}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build>
</model>
`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>
`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>
`;
  saveZip(name, [
    ['[Content_Types].xml', Buffer.from(types)],
    ['_rels/.rels', Buffer.from(rels)],
    ['3D/3dmodel.model', Buffer.from(model)],
  ]);
}

/** A closed box from `min` to `max`, faces outward. */
function box([x0, y0, z0], [x1, y1, z1]) {
  const c = (i) => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return quads.flatMap(([a, b, d, e]) => [[c(a), c(b), c(d)], [c(a), c(d), c(e)]]);
}

/** A solid turned around Z from a profile of [radius, z] points, bottom to top. */
function lathe(profile, n = 48) {
  const tris = [];
  const at = (r, z, i) => [Math.cos((i / n) * TAU) * r, Math.sin((i / n) * TAU) * r, z];
  for (let k = 0; k < profile.length - 1; k++) {
    const [r0, z0] = profile[k];
    const [r1, z1] = profile[k + 1];
    for (let i = 0; i < n; i++) {
      const a = at(r0, z0, i), b = at(r0, z0, i + 1), c = at(r1, z1, i + 1), d = at(r1, z1, i);
      if (r0 > 0) tris.push([a, b, c]);
      if (r1 > 0) tris.push([a, c, d]);
    }
  }
  const [rb, zb] = profile[0];
  const [rt, zt] = profile[profile.length - 1];
  for (let i = 0; i < n; i++) {
    if (rb > 0) tris.push([[0, 0, zb], at(rb, zb, i + 1), at(rb, zb, i)]);
    if (rt > 0) tris.push([[0, 0, zt], at(rt, zt, i), at(rt, zt, i + 1)]);
  }
  return tris;
}

/** Points turned so that Z goes along X (for things lying on the bed). */
const lieAlongX = (tris) => tris.map((t) => t.map(([x, y, z]) => [z, x, y + 0]));
const lift = (tris, dz) => tris.map((t) => t.map(([x, y, z]) => [x, y, z + dz]));

// 1. ロケット: a body tube, a nose cone and four fins, lying on its side.
{
  const r = 12;
  const body = lathe([[0, 0], [r, 0], [r, 110], [r * 0.7, 125], [r * 0.3, 140], [0, 148]]);
  const fins = [];
  for (let f = 0; f < 4; f++) {
    const a = (f * TAU) / 4;
    const fin = box([-1.2, r - 2, 0], [1.2, 30, 32]);
    fins.push(...fin.map((t) => t.map(([x, y, z]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z])));
  }
  save('rocket.stl', lift(lieAlongX([...body, ...fins]), 30));
}

// 2. ケーキフォーク: thin and bent; the fitted box is poor, so it is the one to fix by hand.
{
  const N = 60, len = 160, th = 3;
  const tris = [];
  const width = (t) => (t > 0.72 ? 16 : t > 0.62 ? 6 + ((t - 0.62) / 0.1) * 10 : 6);
  const st = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const y = t * len;
    const z = 3 + 14 * Math.sin(t * Math.PI) ** 1.5;
    const h = width(t) / 2;
    st.push([[-h, y, z - th / 2], [h, y, z - th / 2], [h, y, z + th / 2], [-h, y, z + th / 2]]);
  }
  for (let i = 0; i < N; i++)
    for (let c = 0; c < 4; c++) {
      const a = st[i][c], b = st[i][(c + 1) % 4], a2 = st[i + 1][c], b2 = st[i + 1][(c + 1) % 4];
      tris.push([a, b, b2], [a, b2, a2]);
    }
  const [s0, s1] = [st[0], st[N]];
  tris.push([s0[0], s0[2], s0[1]], [s0[0], s0[3], s0[2]], [s1[0], s1[1], s1[2]], [s1[0], s1[2], s1[3]]);
  save('cakefork.stl', tris);
}

// 3. ボール: a ball 6 cm across.
{
  const R = 30, rings = 24, segs = 40;
  const at = (i, j) => {
    const t = (i / rings) * Math.PI, p = (j / segs) * TAU;
    return [Math.sin(t) * Math.cos(p) * R, Math.sin(t) * Math.sin(p) * R, R - Math.cos(t) * R];
  };
  const tris = [];
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segs; j++) {
      if (i > 0) tris.push([at(i, j), at(i, j + 1), at(i + 1, j)]);
      if (i < rings - 1) tris.push([at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)]);
    }
  save('ball.stl', tris);
}

// 4. あきかん: a can with a rim, standing.
save('can.stl', lathe([[0, 0], [24, 0], [26, 4], [26, 116], [24, 120], [20, 122], [0, 122]]));

// 5. チェスのポーン: round and narrow at once; a tube or a ball, depending on the size.
save('pawn.stl', lathe([[0, 0], [16, 0], [16, 5], [13, 8], [9, 12], [6, 22], [5, 30], [9, 32], [9, 34], [5, 36], [7, 39], [8.5, 43], [8, 47], [6, 50], [3, 52], [0, 52.5]], 40));

// 6. L字アングル: two plates at a right angle; only part of it fits in one box.
save('angle.stl', [...box([0, 0, 0], [80, 30, 4]), ...box([0, 0, 0], [4, 30, 50])]);

// 7. コーン (OBJ): a traffic cone on a square base, with a color on each corner.
saveObj('cone.obj', [
  { tris: box([-22, -22, 0], [22, 22, 4]), color: [0.12, 0.16, 0.22] },
  { tris: lathe([[0, 4], [16, 4], [12, 20]], 32), color: [0.98, 0.45, 0.09] },
  { tris: lathe([[12, 20], [10.5, 30]], 32), color: [0.97, 0.98, 0.99] },
  { tris: lathe([[10.5, 30], [6, 50]], 32), color: [0.98, 0.45, 0.09] },
  { tris: lathe([[6, 50], [4.5, 57]], 32), color: [0.97, 0.98, 0.99] },
  { tris: lathe([[4.5, 57], [3, 70], [0, 70]], 32), color: [0.98, 0.45, 0.09] },
]);

// 8. サイコロ (OBJ + MTL + PNG in a zip): a picture on each side.
dice();

// 9. きのこ (3MF): a red cap with white spots on a white stem, each part its own color.
const spots = [];
for (let i = 0; i < 6; i++) {
  const a = (i / 6) * TAU;
  const r = 15;
  // The cap's top is at 34.3 mm here (between [19, 31] and [13, 36]): the spots stick out a little.
  const z = 34;
  spots.push(...lathe([[0, -1.6], [3, -1.6], [3, 0.8], [0, 1.2]], 16).map((tri) => tri.map(([x, y, h]) => [Math.cos(a) * r + x, Math.sin(a) * r + y, z + h])));
}
save3mf('mushroom.3mf', [
  { name: 'stem', color: [0.96, 0.93, 0.86], tris: lathe([[0, 0], [9, 0], [10, 4], [8, 16], [7, 25], [0, 25]], 32) },
  { name: 'cap', color: [0.86, 0.15, 0.15], tris: lathe([[0, 22], [22, 22], [22, 25], [19, 31], [13, 36], [0, 38]], 48) },
  { name: 'spots', color: [1, 1, 1], tris: spots },
]);
