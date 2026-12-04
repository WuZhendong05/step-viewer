const GLB_CAD_UNIT_SCALE = 1000;
const CAD_EDGE_BARYCENTRIC_ATTRIBUTE_NAMES = Object.freeze([
  "_cad_edge_barycentric",
  "_CAD_EDGE_BARYCENTRIC"
]);
const CAD_EDGE_CLASS_ATTRIBUTE_NAMES = Object.freeze([
  "_cad_edge_class",
  "_CAD_EDGE_CLASS"
]);
const GENERATED_STEP_DEFAULT_BASE_COLOR = Object.freeze([0.72, 0.72, 0.72, 1]);
const BASE_COLOR_EPSILON = 1e-6;

function createBoundsAccumulator() {
  return {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };
}

function includeBoundsPoint(bounds, x, y, z) {
  if (![x, y, z].every(Number.isFinite)) {
    return;
  }
  bounds.min[0] = Math.min(bounds.min[0], x);
  bounds.min[1] = Math.min(bounds.min[1], y);
  bounds.min[2] = Math.min(bounds.min[2], z);
  bounds.max[0] = Math.max(bounds.max[0], x);
  bounds.max[1] = Math.max(bounds.max[1], y);
  bounds.max[2] = Math.max(bounds.max[2], z);
}

function boundsFromAccumulator(bounds) {
  if (!bounds?.min?.every(Number.isFinite) || !bounds?.max?.every(Number.isFinite)) {
    return {
      min: [0, 0, 0],
      max: [0, 0, 0],
    };
  }
  return {
    min: [...bounds.min],
    max: [...bounds.max],
  };
}

function rawBaseColorFactor(rawMaterial) {
  const value = rawMaterial?.pbrMetallicRoughness?.baseColorFactor;
  return Array.isArray(value) ? value : null;
}

function colorFactorsEqual(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) {
    return false;
  }
  return right.every((expected, index) => (
    Math.abs(Number(left[index] ?? (index === 3 ? 1 : 0)) - expected) <= BASE_COLOR_EPSILON
  ));
}

function rawMaterialSourceColorHint(rawMaterial) {
  const value = rawMaterial?.extras?.cadSourceColor;
  return value === true || value === false ? value : null;
}

function materialSourceColorHint(material) {
  const value = material?.userData?.cadSourceColor;
  return value === true || value === false ? value : null;
}

function isGeneratedStepDefaultMaterial(rawMaterial, material) {
  return (
    colorFactorsEqual(rawBaseColorFactor(rawMaterial), GENERATED_STEP_DEFAULT_BASE_COLOR) &&
    material?.color?.getHexString?.() === "dddddd"
  );
}

function colorFromMaterial(material, useSourceColors, {
  rawMaterial = null,
  stepTopology = false
} = {}) {
  if (!useSourceColors || !material?.color) {
    return null;
  }
  const sourceColorHint = materialSourceColorHint(material) ?? rawMaterialSourceColorHint(rawMaterial);
  if (sourceColorHint === false) {
    return null;
  }
  if (stepTopology && sourceColorHint !== true && isGeneratedStepDefaultMaterial(rawMaterial, material)) {
    return null;
  }
  return {
    rgb: [material.color.r, material.color.g, material.color.b],
    hex: `#${material.color.getHexString()}`,
    opacity: materialOpacity(material, rawMaterial),
  };
}

function materialOpacity(material, rawMaterial = null) {
  const materialValue = Number(material?.opacity);
  if (Number.isFinite(materialValue)) {
    return Math.min(Math.max(materialValue, 0), 1);
  }
  const rawAlpha = rawBaseColorFactor(rawMaterial)?.[3];
  const rawValue = Number(rawAlpha);
  return Number.isFinite(rawValue) ? Math.min(Math.max(rawValue, 0), 1) : 1;
}

function materialForGroup(material, group) {
  if (Array.isArray(material)) {
    const materialIndex = Number.isInteger(group?.materialIndex) ? group.materialIndex : 0;
    return material[materialIndex] || material[0] || null;
  }
  return material || null;
}

function materialIndexForGroup(group) {
  return Number.isInteger(group?.materialIndex) ? group.materialIndex : 0;
}

function rawMaterialForGroup(rawMaterials, group) {
  if (!Array.isArray(rawMaterials) || rawMaterials.length <= 0) {
    return null;
  }
  return rawMaterials[materialIndexForGroup(group)] || rawMaterials[0] || null;
}

function isBuild123dAxisCorrectionMatrix(matrix) {
  const elements = matrix?.elements;
  if (!Array.isArray(elements) && !(elements instanceof Float32Array)) {
    return false;
  }
  const expected = [
    1, 0, 0, 0,
    0, 0, -1, 0,
    0, 1, 0, 0,
    0, 0, 0, 1,
  ];
  return expected.every((value, index) => Math.abs(Number(elements[index]) - value) < 1e-6);
}

function buildGlbCadRootCorrection(THREE, scene) {
  scene?.updateWorldMatrix?.(true, true);
  const children = Array.isArray(scene?.children) ? scene.children : [];
  if (children.length !== 1 || !isBuild123dAxisCorrectionMatrix(children[0]?.matrixWorld)) {
    return null;
  }
  return new THREE.Matrix4().copy(children[0].matrixWorld).invert();
}

function cadOccurrenceIdForObject(object) {
  let current = object || null;
  while (current) {
    const rawOccurrenceId = String(current.userData?.cadOccurrenceId || "").trim();
    if (rawOccurrenceId) {
      return rawOccurrenceId;
    }
    current = current.parent || null;
  }
  const objectName = String(object?.name || "").trim();
  return /^o\d+(?:\.\d+)*$/.test(objectName) ? objectName : "";
}

function sceneHasCadOccurrenceIds(scene) {
  let found = false;
  scene?.traverse?.((object) => {
    if (found) {
      return;
    }
    found = Boolean(String(object?.userData?.cadOccurrenceId || "").trim());
  });
  return found;
}

function cadVectorFromGlbVector(vector, convertYUpToCad) {
  const x = vector.x * GLB_CAD_UNIT_SCALE;
  const y = vector.y * GLB_CAD_UNIT_SCALE;
  const z = vector.z * GLB_CAD_UNIT_SCALE;
  return convertYUpToCad
    ? { x, y: -z, z: y }
    : { x, y, z };
}

function sourceIndexForSlot(indexAttribute, slot) {
  return indexAttribute ? indexAttribute.getX(slot) : slot;
}

function geometryAttributeByName(geometry, names) {
  for (const name of names) {
    const attribute = geometry?.getAttribute?.(name);
    if (attribute) {
      return attribute;
    }
  }
  return null;
}

function isValidTriangleSource(positions, indexAttribute, sourceStart) {
  for (let offset = 0; offset < 3; offset += 1) {
    const sourceIndex = sourceIndexForSlot(indexAttribute, sourceStart + offset);
    if (sourceIndex < 0 || sourceIndex >= positions.count) {
      return false;
    }
  }
  return true;
}

function countPrimitiveOutputVertices(positions, indexAttribute, sourceStart, triangleVertexCount) {
  let vertexCount = 0;
  for (let localIndex = 0; localIndex < triangleVertexCount; localIndex += 3) {
    if (isValidTriangleSource(positions, indexAttribute, sourceStart + localIndex)) {
      vertexCount += 3;
    }
  }
  return vertexCount;
}

function inspectGlbPrimitive(
  THREE,
  mesh,
  group,
  material,
  useSourceColors,
  rootCorrection,
  convertYUpToCad,
  primitiveIndex = 0,
  partIndex = 0,
  { rawMaterial = null, stepTopology = false } = {}
) {
  const geometry = mesh?.geometry;
  const positions = geometry?.getAttribute?.("position");
  if (!positions || positions.itemSize !== 3 || positions.count <= 0) {
    return null;
  }
  mesh.updateWorldMatrix?.(true, false);
  const matrixWorld = mesh.matrixWorld
    ? (
      rootCorrection
        ? new THREE.Matrix4().multiplyMatrices(rootCorrection, mesh.matrixWorld)
        : new THREE.Matrix4().copy(mesh.matrixWorld)
    )
    : null;
  const normalMatrix = matrixWorld ? new THREE.Matrix3().getNormalMatrix(matrixWorld) : null;
  const normals = geometry.getAttribute("normal");
  const surfaceEdgeBarycentric = geometryAttributeByName(geometry, CAD_EDGE_BARYCENTRIC_ATTRIBUTE_NAMES);
  const surfaceEdgeClass = geometryAttributeByName(geometry, CAD_EDGE_CLASS_ATTRIBUTE_NAMES);
  const indexAttribute = geometry.getIndex?.();
  const sourceStart = Math.max(0, Math.floor(Number(group?.start || 0)));
  const availableCount = indexAttribute?.count || positions.count;
  const rawCount = Math.floor(Number(group?.count || (availableCount - sourceStart)));
  const sourceCount = Math.max(0, Math.min(rawCount, availableCount - sourceStart));
  const triangleVertexCount = sourceCount - (sourceCount % 3);
  if (triangleVertexCount <= 0) {
    return null;
  }
  const vertexCount = countPrimitiveOutputVertices(positions, indexAttribute, sourceStart, triangleVertexCount);
  const triangleCount = Math.floor(vertexCount / 3);
  if (vertexCount <= 0 || triangleCount <= 0) {
    return null;
  }

  const color = colorFromMaterial(material, useSourceColors, {
    rawMaterial,
    stepTopology
  });
  const cadOccurrenceId = cadOccurrenceIdForObject(mesh);
  const label = String(cadOccurrenceId || mesh?.name || mesh?.parent?.name || `glb:${partIndex}`).trim();
  const id = cadOccurrenceId || `glb:${partIndex}`;
  return {
    mesh,
    positions,
    normals,
    surfaceEdgeBarycentric,
    surfaceEdgeClass,
    indexAttribute,
    sourceStart,
    triangleVertexCount,
    matrixWorld,
    normalMatrix,
    convertYUpToCad,
    id,
    occurrenceId: id,
    primitiveIndex: Math.max(0, Math.floor(Number(primitiveIndex) || 0)),
    name: label || id,
    label: label || id,
    color: color?.hex || "",
    opacity: color ? color.opacity : 1,
    hasSourceColors: Boolean(color),
    vertexCount,
    triangleCount,
  };
}

function writeGlbPrimitive(THREE, descriptor, output, offsets) {
  const partBounds = createBoundsAccumulator();
  const positionVector = new THREE.Vector3();
  const normalVector = new THREE.Vector3();
  const vertexOffset = offsets.vertexOffset;
  const triangleOffset = Math.floor(offsets.indexOffset / 3);
  let localVertexCount = 0;

  for (let localIndex = 0; localIndex < descriptor.triangleVertexCount; localIndex += 3) {
    if (!isValidTriangleSource(
      descriptor.positions,
      descriptor.indexAttribute,
      descriptor.sourceStart + localIndex
    )) {
      continue;
    }
    for (let triangleOffsetIndex = 0; triangleOffsetIndex < 3; triangleOffsetIndex += 1) {
      const sourceSlot = descriptor.sourceStart + localIndex + triangleOffsetIndex;
      const sourceIndex = sourceIndexForSlot(descriptor.indexAttribute, sourceSlot);
      const outputVertexIndex = vertexOffset + localVertexCount;
      const outputComponentIndex = outputVertexIndex * 3;
      positionVector.set(
        descriptor.positions.getX(sourceIndex),
        descriptor.positions.getY(sourceIndex),
        descriptor.positions.getZ(sourceIndex)
      );
      if (descriptor.matrixWorld) {
        positionVector.applyMatrix4(descriptor.matrixWorld);
      }
      const cadPosition = cadVectorFromGlbVector(positionVector, descriptor.convertYUpToCad);
      const x = cadPosition.x;
      const y = cadPosition.y;
      const z = cadPosition.z;
      output.vertices[outputComponentIndex] = x;
      output.vertices[outputComponentIndex + 1] = y;
      output.vertices[outputComponentIndex + 2] = z;
      includeBoundsPoint(partBounds, x, y, z);
      includeBoundsPoint(output.bounds, x, y, z);

      if (output.colors && descriptor.colorsAttribute && sourceIndex < descriptor.colorsAttribute.count) {
        // getX/Y/Z denormalize USHORT-normalized attributes; values stay LINEAR, which is
        // what the viewer's vertex-colour material path expects.
        output.colors[outputComponentIndex] = descriptor.colorsAttribute.getX(sourceIndex);
        output.colors[outputComponentIndex + 1] = descriptor.colorsAttribute.getY(sourceIndex);
        output.colors[outputComponentIndex + 2] = descriptor.colorsAttribute.getZ(sourceIndex);
      }

      if (descriptor.normals?.itemSize === 3 && sourceIndex < descriptor.normals.count) {
        normalVector.set(
          descriptor.normals.getX(sourceIndex),
          descriptor.normals.getY(sourceIndex),
          descriptor.normals.getZ(sourceIndex)
        );
        if (descriptor.normalMatrix) {
          normalVector.applyMatrix3(descriptor.normalMatrix).normalize();
        }
        const cadNormal = descriptor.convertYUpToCad
          ? { x: normalVector.x, y: -normalVector.z, z: normalVector.y }
          : normalVector;
        output.normals[outputComponentIndex] = cadNormal.x;
        output.normals[outputComponentIndex + 1] = cadNormal.y;
        output.normals[outputComponentIndex + 2] = cadNormal.z;
      }
      if (output.surfaceEdgeBarycentric && descriptor.surfaceEdgeBarycentric?.itemSize === 3 && sourceIndex < descriptor.surfaceEdgeBarycentric.count) {
        output.surfaceEdgeBarycentric[outputComponentIndex] = descriptor.surfaceEdgeBarycentric.getX(sourceIndex);
        output.surfaceEdgeBarycentric[outputComponentIndex + 1] = descriptor.surfaceEdgeBarycentric.getY(sourceIndex);
        output.surfaceEdgeBarycentric[outputComponentIndex + 2] = descriptor.surfaceEdgeBarycentric.getZ(sourceIndex);
      }
      if (output.surfaceEdgeClass && descriptor.surfaceEdgeClass?.itemSize === 3 && sourceIndex < descriptor.surfaceEdgeClass.count) {
        output.surfaceEdgeClass[outputComponentIndex] = descriptor.surfaceEdgeClass.getX(sourceIndex);
        output.surfaceEdgeClass[outputComponentIndex + 1] = descriptor.surfaceEdgeClass.getY(sourceIndex);
        output.surfaceEdgeClass[outputComponentIndex + 2] = descriptor.surfaceEdgeClass.getZ(sourceIndex);
      }
      output.indices[offsets.indexOffset + localVertexCount] = outputVertexIndex;
      localVertexCount += 1;
    }
  }

  const triangleCount = Math.floor(localVertexCount / 3);
  const part = {
    id: descriptor.id,
    occurrenceId: descriptor.occurrenceId,
    primitiveIndex: descriptor.primitiveIndex,
    name: descriptor.name,
    label: descriptor.label,
    nodeType: "part",
    color: descriptor.color,
    opacity: descriptor.opacity,
    hasSourceColors: descriptor.hasSourceColors,
    bounds: boundsFromAccumulator(partBounds),
    vertexOffset,
    vertexCount: localVertexCount,
    triangleOffset,
    triangleCount,
    edgeIndexOffset: 0,
    edgeIndexCount: 0,
  };

  offsets.vertexOffset += localVertexCount;
  offsets.indexOffset += triangleCount * 3;
  return part;
}

function buildMeshDataFromGltf(THREE, gltf) {
  const declaredMaterials = Array.isArray(gltf?.parser?.json?.materials) && gltf.parser.json.materials.length > 0;
  const rawMaterials = Array.isArray(gltf?.parser?.json?.materials) ? gltf.parser.json.materials : [];
  const rootCorrection = buildGlbCadRootCorrection(THREE, gltf?.scene);
  const hasStepTopology = !!gltf?.parser?.json?.extensions?.STEP_topology;
  const convertYUpToCad = !hasStepTopology && !sceneHasCadOccurrenceIds(gltf?.scene) && !rootCorrection;
  const descriptors = [];
  const colorSet = new Set();
  let totalVertexCount = 0;
  let totalIndexCount = 0;
  let hasSurfaceEdgeAttributes = false;
  const nextPrimitiveIndexByOccurrence = new Map();
  gltf?.scene?.traverse?.((object) => {
    if (!object?.isMesh || !object.geometry) {
      return;
    }
    const occurrenceId = cadOccurrenceIdForObject(object) || String(object?.name || `glb:${descriptors.length}`).trim();
    const primitiveIndexBase = nextPrimitiveIndexByOccurrence.get(occurrenceId) || 0;
    const groups = Array.isArray(object.geometry.groups) && object.geometry.groups.length
      ? object.geometry.groups
      : [null];
    groups.forEach((group, primitiveIndex) => {
      const descriptor = inspectGlbPrimitive(
        THREE,
        object,
        group,
        materialForGroup(object.material, group),
        declaredMaterials,
        rootCorrection,
        convertYUpToCad,
        primitiveIndexBase + primitiveIndex,
        descriptors.length,
        {
          rawMaterial: rawMaterialForGroup(rawMaterials, group),
          stepTopology: hasStepTopology
        }
      );
      if (!descriptor) {
        return;
      }
      descriptor.colorsAttribute = object.geometry.getAttribute?.("color") || null;
      descriptors.push(descriptor);
      totalVertexCount += descriptor.vertexCount;
      totalIndexCount += descriptor.triangleCount * 3;
      hasSurfaceEdgeAttributes ||= Boolean(descriptor.surfaceEdgeBarycentric && descriptor.surfaceEdgeClass);
      if (descriptor.color) {
        colorSet.add(descriptor.color.toLowerCase());
      }
    });
    nextPrimitiveIndexByOccurrence.set(occurrenceId, primitiveIndexBase + groups.length);
  });
  const vertices = new Float32Array(totalVertexCount * 3);
  const indices = new Uint32Array(totalIndexCount);
  const normals = new Float32Array(totalVertexCount * 3);
  const surfaceEdgeBarycentric = hasSurfaceEdgeAttributes
    ? new Float32Array(totalVertexCount * 3)
    : null;
  const surfaceEdgeClass = hasSurfaceEdgeAttributes
    ? new Uint8Array(totalVertexCount * 3)
    : null;
  const parts = [];
  const output = {
    vertices,
    indices,
    normals,
    surfaceEdgeBarycentric,
    surfaceEdgeClass,
    bounds: createBoundsAccumulator(),
  };
  // Vertex colours ride the same de-index walk as positions/normals; absent everywhere,
  // the empty array keeps the old shape.
  const colorsOut = descriptors.some((d) => d.colorsAttribute)
    ? new Float32Array(totalVertexCount * 3)
    : null;
  output.colors = colorsOut;
  const offsets = {
    vertexOffset: 0,
    indexOffset: 0,
  };
  for (const descriptor of descriptors) {
    parts.push(writeGlbPrimitive(THREE, descriptor, output, offsets));
  }
  const colors = colorsOut || new Float32Array(0);
  return {
    vertices,
    indices,
    normals,
    surfaceEdgeBarycentric: surfaceEdgeBarycentric || new Float32Array(0),
    surfaceEdgeClass: surfaceEdgeClass || new Uint8Array(0),
    colors,
    edge_indices: new Uint32Array(0),
    bounds: boundsFromAccumulator(output.bounds),
    parts,
    has_source_colors: colorSet.size > 0,
    sourceColor: colorSet.size === 1 ? [...colorSet][0] : "",
  };
}

function parseGlb(GLTFLoader, decoder, buffer) {
  const loader = new GLTFLoader();
  // Render-artifact packages are written with EXT_meshopt_compression, which is what makes a
  // 66 MB implicit mesh ship at a few MB. It is a REQUIRED extension, so without the decoder
  // registered GLTFLoader rejects the file outright -- registering it here rather than at each
  // call site is why the worker needs no separate wiring: it loads through this same function.
  // KHR_mesh_quantization needs nothing; three's loader supports it natively.
  if (decoder) {
    loader.setMeshoptDecoder(decoder);
  }
  return new Promise((resolve, reject) => {
    loader.parse(buffer, "", resolve, reject);
  });
}

/** meshoptimizer's decoder, ready to hand to GLTFLoader. Loaded once per realm. */
let meshoptDecoderPromise = null;

function loadMeshoptDecoder() {
  if (!meshoptDecoderPromise) {
    meshoptDecoderPromise = import("meshoptimizer")
      .then(async ({ MeshoptDecoder }) => {
        await MeshoptDecoder.ready;
        return MeshoptDecoder;
      })
      // An uncompressed GLB must still load if the decoder is unavailable for any reason;
      // only a meshopt-compressed one fails, and it fails loudly in GLTFLoader.
      .catch(() => null);
  }
  return meshoptDecoderPromise;
}

const FAST_GLB_UNSUPPORTED_EXTENSIONS = new Set([
  "EXT_meshopt_compression",
  "KHR_mesh_quantization",
  "KHR_draco_mesh_compression",
  "KHR_materials_pbrSpecularGlossiness",
]);

function linearChannelToSrgbByte(linear) {
  const c = Math.max(0, Math.min(1, Number(linear) || 0));
  const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(srgb * 255)));
}

function fastColorFromRawMaterial(rawMaterial, declaredMaterials, stepTopology) {
  if (!declaredMaterials) {
    return null;
  }
  const sourceColorHint = rawMaterialSourceColorHint(rawMaterial);
  if (sourceColorHint === false) {
    return null;
  }
  const factor = rawBaseColorFactor(rawMaterial);
  if (stepTopology && sourceColorHint !== true && colorFactorsEqual(factor, GENERATED_STEP_DEFAULT_BASE_COLOR)) {
    return null;
  }
  const r = factor ? Number(factor[0] ?? 1) : 1;
  const g = factor ? Number(factor[1] ?? 1) : 1;
  const b = factor ? Number(factor[2] ?? 1) : 1;
  const a = factor && factor.length >= 4 ? Number(factor[3]) : 1;
  const hex =
    "#" +
    linearChannelToSrgbByte(r).toString(16).padStart(2, "0") +
    linearChannelToSrgbByte(g).toString(16).padStart(2, "0") +
    linearChannelToSrgbByte(b).toString(16).padStart(2, "0");
  const opacity = Number.isFinite(a) ? Math.min(Math.max(a, 0), 1) : 1;
  return { hex, opacity };
}

function glbJsonHeaderUsesMeshopt(buffer) {
  try {
    const view = new DataView(buffer);
    if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
      return false;
    }
    const jsonLen = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLen > view.byteLength) {
      return false;
    }
    const jsonText = new TextDecoder("utf-8").decode(new Uint8Array(buffer, 20, jsonLen));
    return jsonText.includes("EXT_meshopt_compression");
  } catch {
    return false;
  }
}

function fastTypedAccessorView(gltf, bin, accessorIndex, expectedType, expectedComponentTypes) {
  if (!Number.isInteger(accessorIndex)) {
    return null;
  }
  const accessor = gltf.accessors?.[accessorIndex];
  if (!accessor || accessor.sparse || accessor.normalized) {
    return null;
  }
  if (expectedType && accessor.type !== expectedType) {
    return null;
  }
  if (expectedComponentTypes && !expectedComponentTypes.includes(accessor.componentType)) {
    return null;
  }
  const bvIndex = accessor.bufferView;
  if (!Number.isInteger(bvIndex)) {
    return null;
  }
  const bv = gltf.bufferViews?.[bvIndex];
  if (!bv || Number(bv.buffer || 0) !== 0) {
    return null;
  }
  const count = Number(accessor.count || 0);
  const elemComponents = accessor.type === "VEC3" ? 3 : accessor.type === "SCALAR" ? 1 : 0;
  if (!elemComponents || count <= 0) {
    return null;
  }
  const compBytes = accessor.componentType === 5126 || accessor.componentType === 5125 ? 4
    : accessor.componentType === 5123 ? 2
      : accessor.componentType === 5121 ? 1 : 0;
  if (!compBytes) {
    return null;
  }
  if (bv.byteStride && bv.byteStride !== elemComponents * compBytes) {
    return null;
  }
  const byteOffset = bin.byteOffset + Number(bv.byteOffset || 0) + Number(accessor.byteOffset || 0);
  const totalBytes = count * elemComponents * compBytes;
  if (byteOffset < bin.byteOffset || byteOffset + totalBytes > bin.byteOffset + bin.byteLength) {
    return null;
  }
  const totalElems = count * elemComponents;
  if (accessor.componentType === 5126) {
    if (byteOffset % 4 === 0) {
      return new Float32Array(bin.buffer, byteOffset, totalElems);
    }
    return new Float32Array(bin.buffer.slice(byteOffset, byteOffset + totalBytes));
  }
  if (accessor.componentType === 5125) {
    if (byteOffset % 4 === 0) {
      return new Uint32Array(bin.buffer, byteOffset, totalElems);
    }
    return new Uint32Array(bin.buffer.slice(byteOffset, byteOffset + totalBytes));
  }
  if (accessor.componentType === 5123) {
    if (byteOffset % 2 === 0) {
      return new Uint16Array(bin.buffer, byteOffset, totalElems);
    }
    return new Uint16Array(bin.buffer.slice(byteOffset, byteOffset + totalBytes));
  }
  if (accessor.componentType === 5121) {
    return new Uint8Array(bin.buffer, byteOffset, totalElems);
  }
  return null;
}

function isIdentityMatrix16(m) {
  return (
    m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0 &&
    m[4] === 0 && m[5] === 1 && m[6] === 0 && m[7] === 0 &&
    m[8] === 0 && m[9] === 0 && m[10] === 1 && m[11] === 0 &&
    m[12] === 0 && m[13] === 0 && m[14] === 0 && m[15] === 1
  );
}

/**
 * Zero-dependency fast binary GLB mesh extractor for standard uncompressed STEP GLBs.
 * Returns null whenever any compression extension, non-trivial node transform, or
 * unsupported attribute layout is encountered so buildMeshDataFromGlbBuffer falls back
 * seamlessly to Three.js GLTFLoader.
 */
export function tryBuildFastStepGlbMeshData(buffer) {
  const data = new DataView(buffer);
  if (data.byteLength < 20 || data.getUint32(0, true) !== 0x46546c67 || data.getUint32(4, true) !== 2) {
    return null;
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
      return null;
    }
    if (chunkType === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder("utf-8").decode(new Uint8Array(buffer, offset, chunkLength)).trim());
    } else if (chunkType === 0x004e4942) {
      bin = { buffer, byteOffset: offset, byteLength: chunkLength };
    }
    offset += chunkLength;
  }
  if (!json || !bin) {
    return null;
  }
  for (const list of [json.extensionsRequired, json.extensionsUsed]) {
    if (Array.isArray(list) && list.some((ext) => FAST_GLB_UNSUPPORTED_EXTENSIONS.has(ext))) {
      return null;
    }
  }
  const scenes = Array.isArray(json.scenes) ? json.scenes : [];
  const activeScene = scenes[Number.isInteger(json.scene) ? json.scene : 0];
  if (!activeScene || !Array.isArray(activeScene.nodes)) {
    return null;
  }
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const rawMaterials = Array.isArray(json.materials) ? json.materials : [];
  const declaredMaterials = rawMaterials.length > 0;
  const hasStepTopology = Boolean(json.extensions?.STEP_topology);

  // Bail out to GLTFLoader for non-STEP Y-up correction or non-identity transforms.
  let sceneHasCadIds = false;
  for (const n of nodes) {
    if (String(n?.extras?.cadOccurrenceId || "").trim()) {
      sceneHasCadIds = true;
      break;
    }
  }
  if (!hasStepTopology && !sceneHasCadIds) {
    return null;
  }

  const descriptors = [];
  const colorSet = new Set();
  const nextPrimitiveIndexByOccurrence = new Map();
  let totalVertexCount = 0;
  let totalIndexCount = 0;
  let hasSurfaceEdgeAttributes = false;

  const visitNode = (nodeIndex, inheritedOccId) => {
    const node = nodes[nodeIndex];
    if (!node) {
      return true;
    }
    if (node.translation || node.rotation || node.scale || node.skin !== undefined || node.weights) {
      return false;
    }
    if (Array.isArray(node.matrix) && !isIdentityMatrix16(node.matrix)) {
      return false;
    }
    const ownOccId = String(node.extras?.cadOccurrenceId || "").trim();
    const nodeName = String(node.name || "").trim();
    const resolvedOccId = ownOccId || inheritedOccId || (/^o\d+(?:\.\d+)*$/.test(nodeName) ? nodeName : "");

    if (Number.isInteger(node.mesh)) {
      const mesh = meshes[node.mesh];
      if (!mesh || !Array.isArray(mesh.primitives)) {
        return false;
      }
      const occId = resolvedOccId || nodeName || `glb:${descriptors.length}`;
      const primitiveIndexBase = nextPrimitiveIndexByOccurrence.get(occId) || 0;
      for (let primIdx = 0; primIdx < mesh.primitives.length; primIdx += 1) {
        const prim = mesh.primitives[primIdx];
        if (!prim || (prim.mode !== undefined && prim.mode !== 4)) {
          return false;
        }
        const attrs = prim.attributes || {};
        if (attrs.COLOR_0 !== undefined) {
          return false;
        }
        const pos = fastTypedAccessorView(json, bin, attrs.POSITION, "VEC3", [5126]);
        if (!pos) {
          return false;
        }
        const posCount = pos.length / 3;
        const norm = attrs.NORMAL !== undefined ? fastTypedAccessorView(json, bin, attrs.NORMAL, "VEC3", [5126]) : null;
        if (attrs.NORMAL !== undefined && !norm) {
          return false;
        }
        const baryAttr = attrs._CAD_EDGE_BARYCENTRIC ?? attrs._cad_edge_barycentric;
        const classAttr = attrs._CAD_EDGE_CLASS ?? attrs._cad_edge_class;
        const bary = baryAttr !== undefined ? fastTypedAccessorView(json, bin, baryAttr, "VEC3", [5126]) : null;
        const edgeClass = classAttr !== undefined ? fastTypedAccessorView(json, bin, classAttr, "VEC3", [5121]) : null;
        if ((baryAttr !== undefined && !bary) || (classAttr !== undefined && !edgeClass)) {
          return false;
        }
        const idx = prim.indices !== undefined
          ? fastTypedAccessorView(json, bin, prim.indices, "SCALAR", [5121, 5123, 5125])
          : null;
        if (prim.indices !== undefined && !idx) {
          return false;
        }
        const rawCount = idx ? idx.length : posCount;
        const triangleVertexCount = rawCount - (rawCount % 3);
        if (triangleVertexCount <= 0) {
          continue;
        }
        // Validate triangle source bounds and detect sequential 0..N-1 layout.
        let sequential = !idx;
        let validVertexCount = 0;
        if (idx) {
          sequential = true;
          for (let i = 0; i < triangleVertexCount; i += 3) {
            const a = idx[i];
            const b = idx[i + 1];
            const c = idx[i + 2];
            if (a < posCount && b < posCount && c < posCount) {
              validVertexCount += 3;
              if (sequential && (a !== i || b !== i + 1 || c !== i + 2)) {
                sequential = false;
              }
            } else {
              sequential = false;
            }
          }
        } else {
          validVertexCount = triangleVertexCount;
        }
        const triangleCount = (validVertexCount / 3) | 0;
        if (validVertexCount <= 0 || triangleCount <= 0) {
          continue;
        }
        const rawMaterial = Number.isInteger(prim.material) ? (rawMaterials[prim.material] || null) : (rawMaterials[0] || null);
        const color = fastColorFromRawMaterial(rawMaterial, declaredMaterials, hasStepTopology);
        const id = resolvedOccId || `glb:${descriptors.length}`;
        const label = String(resolvedOccId || nodeName || mesh.name || `glb:${descriptors.length}`).trim();
        descriptors.push({
          pos,
          posCount,
          norm,
          bary,
          edgeClass,
          idx,
          triangleVertexCount,
          sequential,
          id,
          occurrenceId: id,
          primitiveIndex: primitiveIndexBase + primIdx,
          name: label || id,
          label: label || id,
          color: color?.hex || "",
          opacity: color ? color.opacity : 1,
          hasSourceColors: Boolean(color),
          vertexCount: validVertexCount,
          triangleCount,
        });
        totalVertexCount += validVertexCount;
        totalIndexCount += triangleCount * 3;
        hasSurfaceEdgeAttributes ||= Boolean(bary && edgeClass);
        if (color?.hex) {
          colorSet.add(color.hex.toLowerCase());
        }
      }
      nextPrimitiveIndexByOccurrence.set(occId, primitiveIndexBase + mesh.primitives.length);
    }

    if (Array.isArray(node.children)) {
      for (const childIdx of node.children) {
        if (!visitNode(childIdx, resolvedOccId)) {
          return false;
        }
      }
    }
    return true;
  };

  for (const rootIdx of activeScene.nodes) {
    if (!visitNode(rootIdx, "")) {
      return null;
    }
  }

  const vertices = new Float32Array(totalVertexCount * 3);
  const indices = new Uint32Array(totalIndexCount);
  const normals = new Float32Array(totalVertexCount * 3);
  const surfaceEdgeBarycentric = hasSurfaceEdgeAttributes ? new Float32Array(totalVertexCount * 3) : null;
  const surfaceEdgeClass = hasSurfaceEdgeAttributes ? new Uint8Array(totalVertexCount * 3) : null;
  const parts = [];

  let gMinX = Infinity, gMinY = Infinity, gMinZ = Infinity;
  let gMaxX = -Infinity, gMaxY = -Infinity, gMaxZ = -Infinity;
  let vertexOffset = 0;
  let indexOffset = 0;

  for (const desc of descriptors) {
    let pMinX = Infinity, pMinY = Infinity, pMinZ = Infinity;
    let pMaxX = -Infinity, pMaxY = -Infinity, pMaxZ = -Infinity;
    const triangleOffset = (indexOffset / 3) | 0;
    const pos = desc.pos;
    const norm = desc.norm;
    const bary = desc.bary;
    const edgeClass = desc.edgeClass;
    let localVertexCount = 0;

    if (desc.sequential && desc.vertexCount === desc.triangleVertexCount) {
      const count = desc.vertexCount;
      const base3 = vertexOffset * 3;
      const len3 = count * 3;
      for (let i = 0; i < len3; i += 3) {
        const x = pos[i] * GLB_CAD_UNIT_SCALE;
        const y = pos[i + 1] * GLB_CAD_UNIT_SCALE;
        const z = pos[i + 2] * GLB_CAD_UNIT_SCALE;
        const out = base3 + i;
        vertices[out] = x;
        vertices[out + 1] = y;
        vertices[out + 2] = z;
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          if (x < pMinX) pMinX = x; if (x > pMaxX) pMaxX = x;
          if (y < pMinY) pMinY = y; if (y > pMaxY) pMaxY = y;
          if (z < pMinZ) pMinZ = z; if (z > pMaxZ) pMaxZ = z;
          if (x < gMinX) gMinX = x; if (x > gMaxX) gMaxX = x;
          if (y < gMinY) gMinY = y; if (y > gMaxY) gMaxY = y;
          if (z < gMinZ) gMinZ = z; if (z > gMaxZ) gMaxZ = z;
        }
      }
      if (norm && norm.length >= len3) {
        normals.set(norm.subarray(0, len3), base3);
      }
      if (surfaceEdgeBarycentric && bary && bary.length >= len3) {
        surfaceEdgeBarycentric.set(bary.subarray(0, len3), base3);
      }
      if (surfaceEdgeClass && edgeClass && edgeClass.length >= len3) {
        surfaceEdgeClass.set(edgeClass.subarray(0, len3), base3);
      }
      for (let k = 0; k < count; k += 1) {
        indices[indexOffset + k] = vertexOffset + k;
      }
      localVertexCount = count;
    } else {
      const idx = desc.idx;
      const posCount = desc.posCount;
      const normCount = norm ? (norm.length / 3) | 0 : 0;
      const baryCount = bary ? (bary.length / 3) | 0 : 0;
      const classCount = edgeClass ? (edgeClass.length / 3) | 0 : 0;
      for (let i = 0; i < desc.triangleVertexCount; i += 3) {
        const s0 = idx ? idx[i] : i;
        const s1 = idx ? idx[i + 1] : i + 1;
        const s2 = idx ? idx[i + 2] : i + 2;
        if (s0 >= posCount || s1 >= posCount || s2 >= posCount) {
          continue;
        }
        const tri = [s0, s1, s2];
        for (let t = 0; t < 3; t += 1) {
          const src = tri[t];
          const src3 = src * 3;
          const outV = vertexOffset + localVertexCount;
          const out3 = outV * 3;
          const x = pos[src3] * GLB_CAD_UNIT_SCALE;
          const y = pos[src3 + 1] * GLB_CAD_UNIT_SCALE;
          const z = pos[src3 + 2] * GLB_CAD_UNIT_SCALE;
          vertices[out3] = x;
          vertices[out3 + 1] = y;
          vertices[out3 + 2] = z;
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            if (x < pMinX) pMinX = x; if (x > pMaxX) pMaxX = x;
            if (y < pMinY) pMinY = y; if (y > pMaxY) pMaxY = y;
            if (z < pMinZ) pMinZ = z; if (z > pMaxZ) pMaxZ = z;
            if (x < gMinX) gMinX = x; if (x > gMaxX) gMaxX = x;
            if (y < gMinY) gMinY = y; if (y > gMaxY) gMaxY = y;
            if (z < gMinZ) gMinZ = z; if (z > gMaxZ) gMaxZ = z;
          }
          if (norm && src < normCount) {
            normals[out3] = norm[src3];
            normals[out3 + 1] = norm[src3 + 1];
            normals[out3 + 2] = norm[src3 + 2];
          }
          if (surfaceEdgeBarycentric && bary && src < baryCount) {
            surfaceEdgeBarycentric[out3] = bary[src3];
            surfaceEdgeBarycentric[out3 + 1] = bary[src3 + 1];
            surfaceEdgeBarycentric[out3 + 2] = bary[src3 + 2];
          }
          if (surfaceEdgeClass && edgeClass && src < classCount) {
            surfaceEdgeClass[out3] = edgeClass[src3];
            surfaceEdgeClass[out3 + 1] = edgeClass[src3 + 1];
            surfaceEdgeClass[out3 + 2] = edgeClass[src3 + 2];
          }
          indices[indexOffset + localVertexCount] = outV;
          localVertexCount += 1;
        }
      }
    }

    const triangleCount = Math.floor(localVertexCount / 3);
    const partBounds = Number.isFinite(pMinX) && Number.isFinite(pMaxX)
      ? { min: [pMinX, pMinY, pMinZ], max: [pMaxX, pMaxY, pMaxZ] }
      : { min: [0, 0, 0], max: [0, 0, 0] };
    parts.push({
      id: desc.id,
      occurrenceId: desc.occurrenceId,
      primitiveIndex: desc.primitiveIndex,
      name: desc.name,
      label: desc.label,
      nodeType: "part",
      color: desc.color,
      opacity: desc.opacity,
      hasSourceColors: desc.hasSourceColors,
      bounds: partBounds,
      vertexOffset,
      vertexCount: localVertexCount,
      triangleOffset,
      triangleCount,
      edgeIndexOffset: 0,
      edgeIndexCount: 0,
    });
    vertexOffset += localVertexCount;
    indexOffset += triangleCount * 3;
  }

  const globalBounds = Number.isFinite(gMinX) && Number.isFinite(gMaxX)
    ? { min: [gMinX, gMinY, gMinZ], max: [gMaxX, gMaxY, gMaxZ] }
    : { min: [0, 0, 0], max: [0, 0, 0] };

  return {
    vertices,
    indices,
    normals,
    surfaceEdgeBarycentric: surfaceEdgeBarycentric || new Float32Array(0),
    surfaceEdgeClass: surfaceEdgeClass || new Uint8Array(0),
    colors: new Float32Array(0),
    edge_indices: new Uint32Array(0),
    bounds: globalBounds,
    parts,
    has_source_colors: colorSet.size > 0,
    sourceColor: colorSet.size === 1 ? [...colorSet][0] : "",
  };
}

export async function buildMeshDataFromGlbBufferViaThree(buffer) {
  const needsMeshopt = glbJsonHeaderUsesMeshopt(buffer);
  const [THREE, { GLTFLoader }, decoder] = await Promise.all([
    import("three"),
    import("three/examples/jsm/loaders/GLTFLoader.js"),
    needsMeshopt ? loadMeshoptDecoder() : Promise.resolve(null),
  ]);
  const gltf = await parseGlb(GLTFLoader, decoder, buffer);
  return buildMeshDataFromGltf(THREE, gltf);
}

export async function buildMeshDataFromGlbBuffer(buffer) {
  const fast = tryBuildFastStepGlbMeshData(buffer);
  if (fast) {
    return fast;
  }
  return buildMeshDataFromGlbBufferViaThree(buffer);
}
