import { describe, expect, it } from 'vitest';
import { buildObjMesh, parseMtl, parseObj, type MaterialLook } from './objMesh';
import { bakeMesh, decodeMesh, fitShapes, bestFit, hasLook, measureMesh, meshIdOf, plainMesh, thinMesh, unbakeMesh, type SourceMesh } from './stlMesh';

/** A cube from 0 to 10 with each side its own material and its own picture corners (as exporters write it). */
function cubeObj() {
  const vs = Array.from({ length: 8 }, (_, i) => `v ${i & 1 ? 10 : 0} ${i & 2 ? 10 : 0} ${i & 4 ? 10 : 0}`);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const faces = quads.map((q, i) => `usemtl ${i < 3 ? 'red' : 'pic'}\nf ${q.map((v, k) => `${v + 1}/${k + 1}`).join(' ')}`);
  return `mtllib cube.mtl\n${vs.join('\n')}\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\n${faces.join('\n')}\n`;
}

const mtl = `newmtl red\nKd 1 0 0\nnewmtl pic\nKd 0.8 0.8 0.8\nmap_Kd -s 1 1 1 -clamp on textures/My Wood.png\n`;
const tile = { u: 0.5, v: 0.25, w: 0.25, h: 0.5 };
const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/** A ball of `rings` × `segs` with a picture place running around it (u) and up it (v), and a red cap. */
function ballObj(rings: number, segs: number) {
  const lines: string[] = [];
  for (let i = 0; i <= rings; i++)
    for (let j = 0; j <= segs; j++) {
      const t = (i / rings) * Math.PI;
      const p = (j / segs) * Math.PI * 2;
      lines.push(`v ${Math.sin(t) * Math.cos(p) * 30} ${Math.cos(t) * 30} ${Math.sin(t) * Math.sin(p) * 30}`, `vt ${j / segs} ${1 - i / rings}`);
    }
  const at = (i: number, j: number) => i * (segs + 1) + j + 1;
  for (let i = 0; i < rings; i++) {
    lines.push(`usemtl ${i < 2 ? 'red' : 'pic'}`);
    for (let j = 0; j < segs; j++) lines.push(`f ${[at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)].map((v) => `${v}/${v}`).join(' ')}`);
  }
  return lines.join('\n');
}

describe('reading OBJ colors and pictures', () => {
  it('reads the materials, their colors and the picture names past their options', () => {
    const data = parseObj(cubeObj());
    expect(data.mtllibs).toEqual(['cube.mtl']);
    expect(data.materials).toEqual(['red', 'pic']);
    const m = parseMtl(mtl);
    expect(m.get('red')).toEqual({ color: [1, 0, 0], picture: null });
    expect(m.get('pic')?.picture).toBe('textures/My Wood.png');
  });

  it('gives faces their material color, and pictured faces white with places in their tile', () => {
    const data = parseObj(cubeObj());
    const looks: MaterialLook[] = [
      { color: [1, 0, 0], tile: null },
      { color: [0.8, 0.8, 0.8], tile },
    ];
    const mesh = buildObjMesh(data, looks, [0.5, 0.01]);
    expect(mesh.col).toBeDefined();
    expect(mesh.uv).toBeDefined();
    expect(mesh.idx.length / 3).toBe(12);
    const nv = mesh.pos.length / 3;
    let red = 0;
    for (let v = 0; v < nv; v++) {
      const [r, g, b] = [0, 1, 2].map((k) => mesh.col![v * 3 + k]);
      const [u, w] = [mesh.uv![v * 2], mesh.uv![v * 2 + 1]];
      if (r === 1 && g === 0 && b === 0) {
        red++;
        expect(u).toBeCloseTo(0.5, 6);
        expect(w).toBeCloseTo(0.01, 6);
      } else {
        expect([r, g, b]).toEqual([1, 1, 1]);
        expect(u).toBeGreaterThanOrEqual(tile.u - 1e-6);
        expect(u).toBeLessThanOrEqual(tile.u + tile.w + 1e-6);
        expect(w).toBeGreaterThanOrEqual(tile.v - 1e-6);
        expect(w).toBeLessThanOrEqual(tile.v + tile.h + 1e-6);
      }
    }
    // Corners are split where the color or the picture place changes: more than the 8 of a plain cube.
    expect(red).toBeGreaterThan(0);
    expect(nv).toBeGreaterThan(8);
  });

  it('uses the colors written on the corners when there is no MTL file', () => {
    const data = parseObj('v 0 0 0 1 0 0\nv 10 0 0 0 255 0\nv 0 10 0 0 0 1\nf 1 2 3\n');
    const mesh = buildObjMesh(data);
    expect(Array.from(mesh.col!)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(mesh.uv).toBeUndefined();
  });

  it('keeps corners at one place apart when their own colors differ', () => {
    const data = parseObj('v 0 0 0 1 0 0\nv 10 0 0 1 0 0\nv 0 10 0 1 0 0\nv 0 0 0 1 1 1\nv 10 0 0 1 1 1\nv 0 -10 0 1 1 1\nf 1 2 3\nf 4 6 5\n');
    const mesh = buildObjMesh(data);
    expect(mesh.pos.length / 3).toBe(6);
    const colors = new Set(Array.from({ length: 6 }, (_, v) => Array.from(mesh.col!.subarray(v * 3, v * 3 + 3)).join(',')));
    expect(colors).toEqual(new Set(['1,0,0', '1,1,1']));
  });

  it('stays plain when nothing has a color', () => {
    const mesh = buildObjMesh(parseObj('v 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3\n'));
    expect(mesh.col).toBeUndefined();
    expect(hasLook(mesh)).toBe(false);
  });

  it('keeps colors sharp and picture places inside their tile when thinning', () => {
    const data = parseObj(ballObj(60, 80));
    const mesh = buildObjMesh(data, [{ color: [1, 0, 0], tile: null }, { color: null, tile }], [0.5, 0.01]);
    const thin = thinMesh({ ...mesh, texture: fakeJpeg }, 400);
    expect(thin.idx.length / 3).toBeLessThanOrEqual(400);
    expect(thin.texture).toBe(fakeJpeg);
    const nv = thin.pos.length / 3;
    for (let v = 0; v < nv; v++) {
      const red = thin.col![v * 3 + 1] === 0;
      const white = thin.col![v * 3 + 1] === 1 && thin.col![v * 3] === 1;
      // No vertex mixes the red cap with the picture.
      expect(red || white).toBe(true);
      if (white) {
        expect(thin.uv![v * 2]).toBeGreaterThanOrEqual(tile.u - 1e-6);
        expect(thin.uv![v * 2]).toBeLessThanOrEqual(tile.u + tile.w + 1e-6);
      }
    }
  });
});

describe('looks with colors and pictures as bytes', () => {
  const look = (): SourceMesh => {
    const data = parseObj(cubeObj());
    return { ...buildObjMesh(data, [{ color: [1, 0, 0], tile: null }, { color: null, tile }], [0.5, 0.01]), texture: fakeJpeg };
  };
  const fitOf = (mesh: SourceMesh) => {
    const fits = fitShapes(measureMesh(mesh), 0.005);
    return fits[bestFit(fits)!]!;
  };

  it('carries the colors, picture places and picture there and back', () => {
    const mesh = look();
    const { bytes } = bakeMesh(mesh, 0.005, fitOf(mesh));
    const decoded = decodeMesh(bytes)!;
    expect(decoded).not.toBeNull();
    expect(decoded.col!.length).toBe(mesh.pos.length);
    expect(Array.from(decoded.texture!)).toEqual(Array.from(fakeJpeg));
    for (let i = 0; i < mesh.uv!.length; i++) expect(decoded.uv![i]).toBeCloseTo(mesh.uv![i], 4);
    const again = unbakeMesh(decoded, false);
    expect(hasLook(again)).toBe(true);
    expect(meshIdOf(bakeMesh(again, 1, { ...fitOf(mesh), center: [0, 0, 0] }).bytes)).toBe(meshIdOf(bakeMesh(again, 1, { ...fitOf(mesh), center: [0, 0, 0] }).bytes));
  });

  it('writes a plain look as before, so its name does not change', () => {
    const mesh = look();
    const plain = bakeMesh(plainMesh(mesh), 0.005, fitOf(mesh)).bytes;
    expect(plain[0]).toBe(1);
    expect(decodeMesh(plain)?.col).toBeUndefined();
  });

  it('refuses bytes that do not add up', () => {
    const mesh = look();
    const { bytes } = bakeMesh(mesh, 0.005, fitOf(mesh));
    expect(decodeMesh(bytes.subarray(0, bytes.length - 1))).toBeNull();
    const badPicture = bytes.slice();
    badPicture[badPicture.length - fakeJpeg.length] = 0;
    expect(decodeMesh(badPicture)).toBeNull();
    const badFlags = bytes.slice();
    badFlags[1] = 2;
    expect(decodeMesh(badFlags)).toBeNull();
  });
});
