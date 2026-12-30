import test from "node:test";
import assert from "node:assert/strict";
import { convert, unb64 } from "../assets/admin/glb.js";

// malý GLB jako z DEHNplanu: vodiče jsou tenké pásky, souřadnice v mm, Y nahoru
function glb(vodice) {
  const bin = [], bufferViews = [], accessors = [], meshes = [], nodes = [];
  let off = 0;
  const pridej = (arr, type, componentType) => {
    const b = Buffer.from(arr.buffer);
    bufferViews.push({ buffer: 0, byteOffset: off, byteLength: b.length });
    accessors.push({ bufferView: bufferViews.length - 1, componentType, count: arr.length / (type === "VEC3" ? 3 : 1), type });
    bin.push(b); off += b.length;
    return accessors.length - 1;
  };
  const deti = [];
  for (const { kod = "819135", x = 0, od = 0, delka } of vodice) {
    const P = pridej(new Float32Array([x, 0, od, x + 5, 0, od, x, 0, od + delka, x + 5, 0, od + delka]), "VEC3", 5126), I = pridej(new Uint32Array([0, 1, 2, 1, 3, 2]), "SCALAR", 5125);
    meshes.push({ primitives: [{ attributes: { POSITION: P }, indices: I }] });
    nodes.push({ mesh: meshes.length - 1, matrix: [.001, 0, 0, 0, 0, .001, 0, 0, 0, 0, .001, 0, 0, 0, 0, 1], extras: { properties: [{ name: "entityType", value: "CableSegment" }, { name: "buildingsystems.kernel.flowsegment.length", value: delka }] } });
    nodes.push({ name: `${kod}: HVI long`, children: [nodes.length - 1] });
    deti.push(nodes.length - 1);
  }
  nodes.push({ name: "koren", children: deti });
  let j = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [nodes.length - 1] }], nodes, meshes, accessors, bufferViews, buffers: [{ byteLength: off }] }));
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 32)]);
  const b = Buffer.concat(bin), h = Buffer.alloc(20), k = Buffer.alloc(8);
  h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + j.length + b.length, 8); h.writeUInt32LE(j.length, 12); h.writeUInt32LE(0x4e4f534a, 16);
  k.writeUInt32LE(b.length, 0); k.writeUInt32LE(0x004e4942, 4);
  const v = Buffer.concat([h, j, k, b]);
  return v.buffer.slice(v.byteOffset, v.byteOffset + v.length);
}

test("GLB: délky, číslo výrobku a osa Z nahoru", () => {
  const r = convert(glb([{ delka: 5000 }]), "x.glb");
  assert.equal(r.items.length, 1);
  assert.deepEqual([r.items[0].k, r.items[0].c, r.items[0].l], ["819135", "HVI vodiče", 5]);
  assert.deepEqual(r.items[0].b.map((x) => x + 0), [0, -5, 0, 0.005, 0, 0]);
  assert.equal(unb64(r.groups[0].p, Float32Array).length, 12);
});

test("GLB: starší verze překresleného vodiče se vynechá, souběh dvou vodičů zůstane", () => {
  const prekresleny = convert(glb([{ delka: 5000 }, { delka: 6000 }]), "x.glb");
  assert.equal(prekresleny.ghosts, 1);
  assert.deepEqual(prekresleny.items.map((x) => x.l), [6]);
  const soubeh = convert(glb([{ delka: 5000 }, { x: 200, delka: 5000 }, { kod: "840028", delka: 5000 }]), "x.glb");
  assert.equal(soubeh.ghosts, 0);
  assert.equal(soubeh.items.length, 3);
});

test("GLB: jiný soubor se odmítne srozumitelně", () => {
  assert.throws(() => convert(new ArrayBuffer(64), "x"), /není soubor GLB/);
});
