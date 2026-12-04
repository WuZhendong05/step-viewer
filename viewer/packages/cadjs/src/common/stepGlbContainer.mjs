import {
  STEP_EDGE_BARYCENTRIC_ATTRIBUTE,
  STEP_EDGE_CLASS_ATTRIBUTE,
  STEP_TOPOLOGY_EXTENSION,
  STEP_TOPOLOGY_SCHEMA_VERSION,
  isCurrentStepTopologySchemaVersion
} from "./stepTopology.mjs";

function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parseGlbContainer(arrayBuffer) {
  const data = new DataView(arrayBuffer);
  if (data.byteLength < 20 || data.getUint32(0, true) !== 0x46546c67 || data.getUint32(4, true) !== 2) {
    throw new Error("Invalid GLB topology container");
  }
  const totalLength = Math.min(data.getUint32(8, true), data.byteLength);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= totalLength) {
    const chunkLength = data.getUint32(offset, true);
    const chunkType = data.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLength > totalLength) {
      throw new Error("Invalid GLB chunk length");
    }
    if (chunkType === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder("utf-8").decode(new Uint8Array(arrayBuffer, offset, chunkLength)).trim());
    } else if (chunkType === 0x004e4942) {
      bin = {
        buffer: arrayBuffer,
        byteOffset: offset,
        byteLength: chunkLength,
      };
    }
    offset += chunkLength;
  }
  if (!json || !bin) {
    throw new Error("GLB topology requires JSON and BIN chunks");
  }
  return { json, bin };
}

function glbBufferViewRange(gltf, bin, viewIndex) {
  const index = Number(viewIndex);
  const view = Array.isArray(gltf?.bufferViews) ? gltf.bufferViews[index] : null;
  if (!Number.isInteger(index) || !view || Number(view.buffer || 0) !== 0) {
    return null;
  }
  const byteOffset = bin.byteOffset + Number(view.byteOffset || 0);
  const byteLength = Number(view.byteLength || 0);
  if (!Number.isFinite(byteOffset) || !Number.isFinite(byteLength) || byteLength < 0) {
    return null;
  }
  if (byteOffset < bin.byteOffset || byteOffset + byteLength > bin.byteOffset + bin.byteLength) {
    return null;
  }
  return { byteOffset, byteLength };
}

function buildTypedView(glb, view, { copy = false } = {}) {
  if (!isObject(view)) {
    return null;
  }
  const range = glbBufferViewRange(glb.json, glb.bin, view.bufferView);
  if (!range) {
    return null;
  }
  const count = Number(view.count || 0);
  const relativeOffset = Number(view.byteOffset || 0);
  if (!Number.isFinite(count) || count < 0 || !Number.isFinite(relativeOffset) || relativeOffset < 0) {
    return null;
  }
  const byteOffset = range.byteOffset + relativeOffset;
  if (view.dtype === "float32") {
    const viewArr = new Float32Array(glb.bin.buffer, byteOffset, count);
    return copy ? viewArr.slice() : viewArr;
  }
  if (view.dtype === "uint32") {
    const viewArr = new Uint32Array(glb.bin.buffer, byteOffset, count);
    return copy ? viewArr.slice() : viewArr;
  }
  return null;
}

function buildSelectorBuffers(manifest, glb, { copy = false } = {}) {
  const views = manifest?.buffers?.views;
  if (!isObject(views)) {
    return {};
  }
  const output = {};
  for (const [name, view] of Object.entries(views)) {
    const typed = buildTypedView(glb, view, { copy });
    if (typed) {
      output[name] = typed;
    }
  }
  return output;
}

function glbPrimitivesHaveSurfaceEdgeAttributes(glb) {
  const meshes = Array.isArray(glb?.json?.meshes) ? glb.json.meshes : [];
  let primitiveCount = 0;
  for (const mesh of meshes) {
    for (const primitive of Array.isArray(mesh?.primitives) ? mesh.primitives : []) {
      primitiveCount += 1;
      const attributes = primitive?.attributes || {};
      if (
        attributes[STEP_EDGE_BARYCENTRIC_ATTRIBUTE] === undefined ||
        attributes[STEP_EDGE_CLASS_ATTRIBUTE] === undefined
      ) {
        return false;
      }
    }
  }
  return primitiveCount > 0;
}

export function stepTopologyExtension(glb) {
  const extension = glb.json?.extensions?.[STEP_TOPOLOGY_EXTENSION];
  if (!isObject(extension)) {
    throw new Error(`GLB is missing ${STEP_TOPOLOGY_EXTENSION}`);
  }
  if (!isCurrentStepTopologySchemaVersion(extension.schemaVersion)) {
    throw new Error(`Unsupported ${STEP_TOPOLOGY_EXTENSION} schemaVersion ${extension.schemaVersion || "unknown"}; expected ${STEP_TOPOLOGY_SCHEMA_VERSION}`);
  }
  if (extension.edgeView === undefined || extension.edgeView === null) {
    throw new Error(`${STEP_TOPOLOGY_EXTENSION} edgeView is not available`);
  }
  if (!glbPrimitivesHaveSurfaceEdgeAttributes(glb)) {
    throw new Error(`${STEP_TOPOLOGY_EXTENSION} requires ${STEP_EDGE_BARYCENTRIC_ATTRIBUTE} and ${STEP_EDGE_CLASS_ATTRIBUTE} on every STEP mesh primitive`);
  }
  return extension;
}

function parseJsonBufferView(glb, viewIndex, encoding = "utf-8") {
  const range = glbBufferViewRange(glb.json, glb.bin, viewIndex);
  if (!range) {
    return null;
  }
  const bytes = new Uint8Array(glb.bin.buffer, range.byteOffset, range.byteLength);
  return JSON.parse(new TextDecoder(String(encoding || "utf-8")).decode(bytes));
}

export function topologyIndexFromGlbBuffer(arrayBuffer) {
  const glb = parseGlbContainer(arrayBuffer);
  const extension = stepTopologyExtension(glb);
  const manifest = parseJsonBufferView(glb, extension.indexView, extension.encoding);
  if (!isObject(manifest)) {
    throw new Error(`${STEP_TOPOLOGY_EXTENSION} indexView is invalid`);
  }
  if (!isCurrentStepTopologySchemaVersion(manifest.schemaVersion)) {
    throw new Error(`Unsupported ${STEP_TOPOLOGY_EXTENSION} index schemaVersion ${manifest.schemaVersion || "unknown"}; expected ${STEP_TOPOLOGY_SCHEMA_VERSION}`);
  }
  return manifest;
}

export function selectorBundleFromGlbBuffer(arrayBuffer, { copyBuffers = false } = {}) {
  const glb = parseGlbContainer(arrayBuffer);
  const extension = stepTopologyExtension(glb);
  const manifest = parseJsonBufferView(glb, extension.selectorView, extension.encoding);
  if (!isObject(manifest)) {
    throw new Error(`${STEP_TOPOLOGY_EXTENSION} selectorView is not available`);
  }
  if (!isCurrentStepTopologySchemaVersion(manifest.schemaVersion)) {
    throw new Error(`Unsupported ${STEP_TOPOLOGY_EXTENSION} selector schemaVersion ${manifest.schemaVersion || "unknown"}; expected ${STEP_TOPOLOGY_SCHEMA_VERSION}`);
  }
  if (manifest?.buffers?.littleEndian === false) {
    throw new Error("Big-endian selector buffers are not supported");
  }
  return {
    manifest,
    buffers: buildSelectorBuffers(manifest, glb, { copy: copyBuffers }),
  };
}

export function displayEdgeBundleFromGlbBuffer(arrayBuffer, { copyBuffers = false } = {}) {
  const glb = parseGlbContainer(arrayBuffer);
  const extension = stepTopologyExtension(glb);
  const manifest = parseJsonBufferView(glb, extension.edgeView, extension.encoding);
  if (!isObject(manifest)) {
    throw new Error(`${STEP_TOPOLOGY_EXTENSION} edgeView is not available`);
  }
  if (!isCurrentStepTopologySchemaVersion(manifest.schemaVersion)) {
    throw new Error(`Unsupported ${STEP_TOPOLOGY_EXTENSION} edgeView schemaVersion ${manifest.schemaVersion || "unknown"}; expected ${STEP_TOPOLOGY_SCHEMA_VERSION}`);
  }
  if (String(manifest.profile || "") !== "surface-edges") {
    throw new Error(`${STEP_TOPOLOGY_EXTENSION} edgeView has unsupported profile ${manifest.profile || "unknown"}`);
  }
  if (manifest?.buffers?.littleEndian === false) {
    throw new Error("Big-endian edgeView buffers are not supported");
  }
  return {
    manifest,
    buffers: buildSelectorBuffers(manifest, glb, { copy: copyBuffers }),
  };
}
