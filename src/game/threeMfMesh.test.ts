import { describe, expect, it } from 'vitest';
import { buildObjMesh } from './objMesh';
import { hasLook, measureMesh, StlError } from './stlMesh';
import { is3mf, read3mf } from './threeMfMesh';

const enc = new TextEncoder();
const entry = (name: string, text: string) => ({ name, data: enc.encode(text) });

/** A cube from 0 to `s` (Z up), its 12 triangles, with `tri(i)` giving each triangle's extra attributes. */
function cubeMesh(s: number, tri: (i: number) => string = () => '') {
  const vs = Array.from({ length: 8 }, (_, i) => `<vertex x="${i & 1 ? s : 0}" y="${i & 2 ? s : 0}" z="${i & 4 ? s : 0}"/>`);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const tris = quads.flatMap((q) => [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]);
  return `<mesh><vertices>${vs.join('')}</vertices><triangles>${tris.map((t, i) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}" ${tri(i)}/>`).join('')}</triangles></mesh>`;
}

const model = (body: string, unit = 'millimeter', extra = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="${unit}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" ${extra}>${body}</model>`;

const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

/** The signed volume of the corners as triangles: positive when they face out. */
function volume(pos: Float32Array) {
  let v = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = pos.subarray(i, i + 9);
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
}

describe('reading 3MF files', () => {
  it('knows a 3MF package by its model file', () => {
    expect(is3mf([entry('[Content_Types].xml', ''), entry('3D/3dmodel.model', '')])).toBe(true);
    expect(is3mf([entry('cube.obj', ''), entry('cube.mtl', '')])).toBe(false);
  });

  it('reads the corners in millimeters, Y up, facing out', () => {
    const files = [entry('_rels/.rels', rels), entry('3D/3dmodel.model', model(`<resources><object id="1" type="model">${cubeMesh(2)}</object></resources><build><item objectid="1"/></build>`, 'centimeter'))];
    const { data, pictures } = read3mf(files);
    expect(pictures).toEqual([]);
    expect(data.pos.length).toBe(12 * 9);
    const m = measureMesh(buildObjMesh(data));
    // 2 cm is 20 mm; Z up (0 to 20) is now Y up, and Y (0 to 20) is now −Z.
    expect(m.size.map((v) => Math.round(v))).toEqual([20, 20, 20]);
    expect(Math.max(...data.pos.filter((_, i) => i % 3 === 1))).toBeCloseTo(20);
    expect(Math.min(...data.pos.filter((_, i) => i % 3 === 2))).toBeCloseTo(-20);
    expect(volume(data.pos)).toBeCloseTo(8000);
    expect(Number.isNaN(data.col[0])).toBe(true);
  });

  it('reads base material and color group colors, per object and per triangle and corner', () => {
    const body = `<resources>
      <basematerials id="1"><base name="Red" displaycolor="#FF0000"/><base name="Blue" displaycolor="#0000FFFF"/></basematerials>
      <m:colorgroup id="2"><m:color color="#00FF00"/><m:color color="#FFFFFF"/></m:colorgroup>
      <object id="3" type="model" pid="1" pindex="1">${cubeMesh(10, (i) => (i === 0 ? 'pid="2" p1="0" p2="1" p3="1"' : i === 1 ? 'pid="1" p1="0"' : ''))}</object>
    </resources><build><item objectid="3"/></build>`;
    const { data } = read3mf([entry('3D/3dmodel.model', model(body))]);
    const color = (c: number) => Array.from(data.col.subarray(c * 3, c * 3 + 3));
    expect(color(0)).toEqual([0, 1, 0]);
    expect(color(1)).toEqual([1, 1, 1]);
    expect(color(3)).toEqual([1, 0, 0]);
    expect(color(5)).toEqual([1, 0, 0]);
    expect(color(6)).toEqual([0, 0, 1]);
    const mesh = buildObjMesh(data);
    expect(hasLook(mesh)).toBe(true);
  });

  it('places components and build items, mirrored ones still facing out, from other model files too', () => {
    const part = model(`<resources><object id="7" type="model">${cubeMesh(10)}</object></resources><build/>`);
    const body = `<resources>
      <object id="1" type="model"><components>
        <component objectid="7" p:path="/3D/Objects/part.model" transform="1 0 0 0 1 0 0 0 1 100 0 0"/>
        <component objectid="7" p:path="/3D/Objects/part.model" transform="-1 0 0 0 1 0 0 0 1 -100 0 0"/>
      </components></object>
      <object id="2" type="support">${cubeMesh(10)}</object>
    </resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 5"/><item objectid="2"/></build>`;
    const { data } = read3mf([entry('_rels/.rels', rels), entry('3D/3dmodel.model', model(body)), entry('3D/Objects/part.model', part)]);
    // Two cubes; the support is left out.
    expect(data.pos.length).toBe(2 * 12 * 9);
    const xs = data.pos.filter((_, i) => i % 3 === 0);
    expect(Math.min(...xs)).toBeCloseTo(-110);
    expect(Math.max(...xs)).toBeCloseTo(110);
    // Raised 5 mm (Z in the file, Y here).
    expect(Math.min(...data.pos.filter((_, i) => i % 3 === 1))).toBeCloseTo(5);
    expect(volume(data.pos)).toBeCloseTo(2000);
  });

  it('reads the places on a picture as a material for each picture', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const body = `<resources>
      <m:texture2d id="1" path="/3D/Texture/wood.png" contenttype="image/png"/>
      <m:texture2dgroup id="2" texid="1"><m:tex2coord u="0" v="0"/><m:tex2coord u="1" v="0"/><m:tex2coord u="1" v="1"/></m:texture2dgroup>
      <object id="3" type="model">${cubeMesh(10, () => 'pid="2" p1="0" p2="1" p3="2"')}</object>
    </resources><build><item objectid="3"/></build>`;
    const { data, pictures } = read3mf([entry('3D/3dmodel.model', model(body)), { name: '3D/Texture/wood.png', data: png }]);
    expect(pictures).toEqual([{ path: 'wood.png', bytes: png }]);
    expect(data.materials).toEqual(['wood.png']);
    expect(Array.from(data.mat.subarray(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(data.uv.subarray(0, 6))).toEqual([0, 0, 1, 0, 1, 1]);
    const mesh = buildObjMesh(data, [{ color: null, tile: { u: 0, v: 0, w: 0.5, h: 0.5 } }], [0.75, 0.75]);
    expect(mesh.uv).toBeDefined();
    expect(Math.max(...mesh.uv!)).toBeLessThanOrEqual(0.5);
  });

  it('says a picture the package does not hold is missing', () => {
    const body = `<resources><m:texture2d id="1" path="/3D/Texture/gone.png"/><m:texture2dgroup id="2" texid="1"><m:tex2coord u="0" v="0"/></m:texture2dgroup>
      <object id="3" type="model">${cubeMesh(10, () => 'pid="2" p1="0"')}</object></resources><build><item objectid="3"/></build>`;
    expect(read3mf([entry('3D/3dmodel.model', model(body))]).pictures).toEqual([{ path: 'gone.png', bytes: null }]);
  });

  it('refuses a package with no model or no triangles', () => {
    expect(() => read3mf([entry('readme.txt', 'hi')])).toThrow(StlError);
    expect(() => read3mf([entry('3D/3dmodel.model', model('<resources/><build/>'))])).toThrow(StlError);
  });
});
