import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  buildMeshDataFromGlbBuffer,
  buildMeshDataFromGlbBufferViaThree,
  tryBuildFastStepGlbMeshData,
} from "cadjs/lib/render/glbMeshData.js";
import { selectorBundleFromGlbBuffer } from "cadjs/common/stepGlbContainer.mjs";
import { STEP_TOPOLOGY_SCHEMA_VERSION } from "cadjs/common/stepTopology.mjs";

function padBytes4(bytes, padByte = 0x20) {
  const rem = bytes.length % 4;
  if (rem === 0) {
    return bytes;
  }
  const out = new Uint8Array(bytes.length + (4 - rem));
  out.set(bytes, 0);
  out.fill(padByte, bytes.length);
  return out;
}

function packGlb(jsonObj, binChunks) {
  let totalBin = 0;
  for (const chunk of binChunks) {
    const padded = Math.ceil(chunk.byteLength / 4) * 4;
    totalBin += padded;
  }
  const binBuffer = new Uint8Array(totalBin);
  const bufferViews = [];
  let binOffset = 0;
  for (const chunk of binChunks) {
    const viewBytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    binBuffer.set(viewBytes, binOffset);
    bufferViews.push({
      buffer: 0,
      byteOffset: binOffset,
      byteLength: chunk.byteLength,
    });
    binOffset += Math.ceil(chunk.byteLength / 4) * 4;
  }
  const gltfJson = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: binBuffer.byteLength }],
    bufferViews,
    ...jsonObj,
  };
  const jsonBytes = padBytes4(new TextEncoder().encode(JSON.stringify(gltfJson)), 0x20);
  const totalBytes = 12 + 8 + jsonBytes.byteLength + 8 + binBuffer.byteLength;
  const out = new ArrayBuffer(totalBytes);
  const view = new DataView(out);
  const outBytes = new Uint8Array(out);
  // Header: glTF v2
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalBytes, true);
  // JSON chunk
  view.setUint32(12, jsonBytes.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  outBytes.set(jsonBytes, 20);
  // BIN chunk
  const binChunkStart = 20 + jsonBytes.byteLength;
  view.setUint32(binChunkStart, binBuffer.byteLength, true);
  view.setUint32(binChunkStart + 4, 0x004e4942, true);
  outBytes.set(binBuffer, binChunkStart + 8);
  return out;
}

function buildSyntheticStepGlb({ withTransform = false } = {}) {
  // Part 1: 3 non-sequential vertices + UINT16 indices (1 triangle)
  const pos1 = new Float32Array([
    0, 0, 0,
    10, 0, 0,
    0, 20, 0,
  ]);
  const norm1 = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const bary1 = new Float32Array([
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
  ]);
  const cls1 = new Uint8Array([
    1, 0, 1,
    1, 1, 0,
    0, 1, 1,
  ]);
  const idx1 = new Uint16Array([2, 0, 1]);

  // Part 2: 3 vertices + UINT32 indices (1 triangle)
  const pos2 = new Float32Array([
    5, 5, 1,
    15, 5, 1,
    5, 15, 2,
  ]);
  const norm2 = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const bary2 = new Float32Array([
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
  ]);
  const cls2 = new Uint8Array([
    2, 2, 0,
    2, 0, 2,
    0, 2, 2,
  ]);
  const idx2 = new Uint32Array([0, 1, 2]);

  const accessors = [
    { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [10, 20, 0] },
    { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
    { bufferView: 2, componentType: 5126, count: 3, type: "VEC3" },
    { bufferView: 3, componentType: 5121, count: 3, type: "VEC3" },
    { bufferView: 4, componentType: 5123, count: 3, type: "SCALAR" },
    { bufferView: 5, componentType: 5126, count: 3, type: "VEC3", min: [5, 5, 1], max: [15, 15, 2] },
    { bufferView: 6, componentType: 5126, count: 3, type: "VEC3" },
    { bufferView: 7, componentType: 5126, count: 3, type: "VEC3" },
    { bufferView: 8, componentType: 5121, count: 3, type: "VEC3" },
    { bufferView: 9, componentType: 5125, count: 3, type: "SCALAR" },
  ];

  const selectorViewManifest = new TextEncoder().encode(JSON.stringify({
    schemaVersion: STEP_TOPOLOGY_SCHEMA_VERSION,
    tables: {
      faceColumns: ["selectorId", "occurrenceId", "triStart", "triCount", "stepEntityId"],
    },
    faces: [
      ["face:o1:0", "o1", 0, 1, 101],
      ["face:o2:0", "o2", 1, 1, 202],
    ],
  }));
  const edgeViewManifest = new TextEncoder().encode(JSON.stringify({
    schemaVersion: STEP_TOPOLOGY_SCHEMA_VERSION,
  }));

  return packGlb({
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      {
        name: "asm",
        children: [1, 2],
        ...(withTransform ? { translation: [1, 2, 3] } : {}),
      },
      {
        name: "PartA",
        extras: { cadOccurrenceId: "o1" },
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        mesh: 0,
      },
      {
        name: "PartB",
        extras: { cadOccurrenceId: "o2" },
        mesh: 1,
      },
    ],
    meshes: [
      {
        name: "MeshA",
        primitives: [{
          mode: 4,
          material: 0,
          indices: 4,
          attributes: {
            POSITION: 0,
            NORMAL: 1,
            _CAD_EDGE_BARYCENTRIC: 2,
            _CAD_EDGE_CLASS: 3,
          },
        }],
      },
      {
        name: "MeshB",
        primitives: [{
          mode: 4,
          material: 1,
          indices: 9,
          attributes: {
            POSITION: 5,
            NORMAL: 6,
            _CAD_EDGE_BARYCENTRIC: 7,
            _CAD_EDGE_CLASS: 8,
          },
        }],
      },
    ],
    materials: [
      { name: "Steel", pbrMetallicRoughness: { baseColorFactor: [0.25, 0.5, 0.75, 1] } },
      { name: "Glass", pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 0.5] } },
    ],
    accessors,
    extensions: {
      STEP_topology: {
        schemaVersion: STEP_TOPOLOGY_SCHEMA_VERSION,
        selectorView: 10,
        edgeView: 11,
      },
    },
  }, [pos1, norm1, bary1, cls1, idx1, pos2, norm2, bary2, cls2, idx2, selectorViewManifest, edgeViewManifest]);
}

function assertFloatArrayNear(actual, expected, eps, label) {
  assert.equal(actual.length, expected.length, `${label} length mismatch`);
  for (let i = 0; i < actual.length; i += 1) {
    const diff = Math.abs(actual[i] - expected[i]);
    assert.ok(diff <= eps, `${label}[${i}] mismatch: fast=${actual[i]} three=${expected[i]}`);
  }
}

function assertGlbParity(fast, three) {
  assert.ok(fast, "tryBuildFastStepGlbMeshData must return meshData");
  assertFloatArrayNear(fast.vertices, three.vertices, 1e-5, "vertices");
  assertFloatArrayNear(fast.normals, three.normals, 1e-5, "normals");
  assertFloatArrayNear(fast.surfaceEdgeBarycentric, three.surfaceEdgeBarycentric, 1e-5, "surfaceEdgeBarycentric");
  assert.deepEqual([...fast.indices], [...three.indices]);
  assert.deepEqual([...fast.surfaceEdgeClass], [...three.surfaceEdgeClass]);
  assertFloatArrayNear(fast.bounds.min, three.bounds.min, 1e-5, "bounds.min");
  assertFloatArrayNear(fast.bounds.max, three.bounds.max, 1e-5, "bounds.max");
  assert.equal(fast.has_source_colors, three.has_source_colors);
  assert.equal(fast.sourceColor, three.sourceColor);
  assert.equal(fast.parts.length, three.parts.length);
  for (let i = 0; i < fast.parts.length; i += 1) {
    const fp = fast.parts[i];
    const tp = three.parts[i];
    assert.equal(fp.id, tp.id);
    assert.equal(fp.name, tp.name);
    assert.equal(fp.label, tp.label);
    assert.equal(fp.color, tp.color);
    assert.ok(Math.abs(fp.opacity - tp.opacity) <= 1e-5);
    assert.equal(fp.vertexOffset, tp.vertexOffset);
    assert.equal(fp.vertexCount, tp.vertexCount);
    assert.equal(fp.triangleOffset, tp.triangleOffset);
    assert.equal(fp.triangleCount, tp.triangleCount);
    assertFloatArrayNear(fp.bounds.min, tp.bounds.min, 1e-5, `parts[${i}].bounds.min`);
    assertFloatArrayNear(fp.bounds.max, tp.bounds.max, 1e-5, `parts[${i}].bounds.max`);
  }
}

test("tryBuildFastStepGlbMeshData matches GLTFLoader on synthetic multi-part STEP GLB", async () => {
  const glbBuffer = buildSyntheticStepGlb();
  const fast = tryBuildFastStepGlbMeshData(glbBuffer);
  const three = await buildMeshDataFromGlbBufferViaThree(glbBuffer);
  assertGlbParity(fast, three);

  const selectorBundle = selectorBundleFromGlbBuffer(glbBuffer);
  assert.ok(selectorBundle);
  assert.deepEqual(selectorBundle.manifest.faces, [
    ["face:o1:0", "o1", 0, 1, 101],
    ["face:o2:0", "o2", 1, 1, 202],
  ]);
});

test("tryBuildFastStepGlbMeshData falls back cleanly on non-identity node transforms", async () => {
  const glbBuffer = buildSyntheticStepGlb({ withTransform: true });
  assert.equal(tryBuildFastStepGlbMeshData(glbBuffer), null);
  const resolved = await buildMeshDataFromGlbBuffer(glbBuffer);
  const viaThree = await buildMeshDataFromGlbBufferViaThree(glbBuffer);
  assertGlbParity(resolved, viaThree);
});

test("tryBuildFastStepGlbMeshData matches GLTFLoader on real cadgen GLB when FAST_GLB_PARITY_FILE is set", {
  skip: !process.env.FAST_GLB_PARITY_FILE,
}, async () => {
  const bytes = fs.readFileSync(process.env.FAST_GLB_PARITY_FILE);
  const glbBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const fast = tryBuildFastStepGlbMeshData(glbBuffer);
  const three = await buildMeshDataFromGlbBufferViaThree(glbBuffer);
  assertGlbParity(fast, three);
});
