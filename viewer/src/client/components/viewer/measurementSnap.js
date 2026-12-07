// 测量模式特征捕捉器（纯函数模块，不依赖 React / DOM）。
//
// 优先级（默认 auto 模式）：
//   1. 精确拓扑特征点：边端点 (10px) > 圆心/球心 (12px) > 边中点 (8px)
//   2. 拓扑边 (9px)
//   3. 拓扑面
//   4. 纯网格降级（STL/3MF/普通 GLB）：三角面顶点 (10px) > 自由表面命中点（均标 approximate）

import {
  MEASUREMENT_PRECISION,
  MEASUREMENT_SNAP_KIND,
  toVec3
} from "cadjs/lib/viewer/measurementMath.js";

export const MEASUREMENT_SNAP_MODE = Object.freeze({
  AUTO: "auto",
  POINT: "point"
});

export const SNAP_THRESHOLDS_PX = Object.freeze({
  ENDPOINT: 10,
  CENTER: 12,
  MIDPOINT: 8,
  EDGE: 9,
  MESH_VERTEX: 10
});

export const SNAP_KIND_LABELS = Object.freeze({
  [MEASUREMENT_SNAP_KIND.ENDPOINT]: "端点",
  [MEASUREMENT_SNAP_KIND.CENTER]: "圆心",
  [MEASUREMENT_SNAP_KIND.MIDPOINT]: "中点",
  [MEASUREMENT_SNAP_KIND.EDGE]: "边",
  [MEASUREMENT_SNAP_KIND.FACE]: "面",
  [MEASUREMENT_SNAP_KIND.MESH_VERTEX]: "网格顶点",
  [MEASUREMENT_SNAP_KIND.SURFACE_POINT]: "表面点"
});

function screenDistancePx(projected, cursor) {
  if (!projected || !cursor) {
    return Infinity;
  }
  const dx = Number(projected.x) - Number(cursor.x);
  const dy = Number(projected.y) - Number(cursor.y);
  return Number.isFinite(dx) && Number.isFinite(dy) ? Math.hypot(dx, dy) : Infinity;
}

function dedupeEdges(edges) {
  const seen = new Set();
  const list = [];
  for (const edge of edges || []) {
    const id = String(edge?.id || "").trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    list.push(edge);
  }
  return list;
}

export function isSameMeasurementTarget(a, b) {
  if (!a || !b || a.kind !== b.kind) {
    return false;
  }
  if (a.kind === "point") {
    const ptA = toVec3(a.point);
    const ptB = toVec3(b.point);
    if (!ptA || !ptB) {
      return false;
    }
    return Math.hypot(ptA[0] - ptB[0], ptA[1] - ptB[1], ptA[2] - ptB[2]) <= 1e-6;
  }
  return Boolean(
    a.referenceId &&
    b.referenceId &&
    a.referenceId === b.referenceId &&
    a.snapKind === b.snapKind
  );
}

export function formatEntityTreeTag(reference, fallbackKind = "") {
  const selector = String(reference?.displaySelector || reference?.normalizedSelector || "").trim();
  const selectorType = String(reference?.selectorType || fallbackKind || "").trim().toLowerCase();
  if (selector) {
    const faceMatch = selector.match(/(?:^|\.)f(\d+)$/i);
    if (faceMatch) {
      return `face${faceMatch[1]}`;
    }
    const edgeMatch = selector.match(/(?:^|\.)e(\d+)$/i);
    if (edgeMatch) {
      return `edge${edgeMatch[1]}`;
    }
    return selector;
  }
  const id = String(reference?.id || "").trim();
  const idFace = id.match(/f(\d+)$/i);
  if (selectorType === "face" && idFace) {
    return `face${idFace[1]}`;
  }
  const idEdge = id.match(/e(\d+)$/i);
  if (selectorType === "edge" && idEdge) {
    return `edge${idEdge[1]}`;
  }
  return selectorType === "face" ? "face" : selectorType === "edge" ? "edge" : "";
}

export function buildEdgeMeasurementTarget(edgeReference, hitPoint, samplePoints = []) {
  const pickData = edgeReference?.pickData || {};
  const curveType = String(pickData.curveType || "").trim().toLowerCase();
  const params = pickData.params || {};
  const hasAnalytic = curveType === "line" || curveType === "circle" || curveType === "ellipse";
  return {
    kind: "edge",
    snapKind: MEASUREMENT_SNAP_KIND.EDGE,
    entityTag: formatEntityTreeTag(edgeReference, "edge"),
    referenceId: String(edgeReference?.id || ""),
    partId: String(edgeReference?.partId || ""),
    curveType,
    params,
    length: pickData.length ?? null,
    closed: Boolean(pickData.closed),
    dihedralDeg: pickData.dihedralDeg ?? null,
    center: toVec3(pickData.center),
    point: toVec3(hitPoint) || toVec3(params.midPoint) || toVec3(pickData.center),
    samplePoints,
    precision: hasAnalytic || Number.isFinite(Number(pickData.length))
      ? MEASUREMENT_PRECISION.EXACT
      : MEASUREMENT_PRECISION.APPROXIMATE
  };
}

export function buildFaceMeasurementTarget(faceReference, hitPoint, samplePoints = []) {
  const pickData = faceReference?.pickData || {};
  const surfaceType = String(pickData.surfaceType || "").trim().toLowerCase();
  const params = pickData.params || {};
  const isAnalytic = surfaceType === "plane" ||
    surfaceType === "cylinder" ||
    surfaceType === "cone" ||
    surfaceType === "sphere" ||
    surfaceType === "torus";
  return {
    kind: "face",
    snapKind: MEASUREMENT_SNAP_KIND.FACE,
    entityTag: formatEntityTreeTag(faceReference, "face"),
    referenceId: String(faceReference?.id || ""),
    partId: String(faceReference?.partId || ""),
    surfaceType,
    params,
    area: pickData.area ?? null,
    center: toVec3(pickData.center),
    normal: toVec3(pickData.normal),
    bbox: pickData.bbox || null,
    point: toVec3(hitPoint) || toVec3(pickData.center),
    samplePoints,
    precision: isAnalytic
      ? MEASUREMENT_PRECISION.EXACT
      : MEASUREMENT_PRECISION.APPROXIMATE
  };
}

function collectFeaturePointCandidates({
  edges,
  faceReference,
  getEdgeSamplePoints
}) {
  const candidates = [];

  for (const edge of edges) {
    const pickData = edge?.pickData || {};
    const params = pickData.params || {};
    const curveType = String(pickData.curveType || "").trim().toLowerCase();
    const isFullCircle = params.isFullCircle === true || pickData.closed === true;
    const samples = typeof getEdgeSamplePoints === "function" ? getEdgeSamplePoints(edge) : [];

    // 1. 圆心捕捉（圆/圆弧/椭圆）
    const edgeTag = formatEntityTreeTag(edge, "edge");
    const center = toVec3(params.center);
    if (center && (curveType === "circle" || curveType === "ellipse")) {
      candidates.push({
        snapKind: MEASUREMENT_SNAP_KIND.CENTER,
        priority: 2,
        threshold: SNAP_THRESHOLDS_PX.CENTER,
        point: center,
        precision: MEASUREMENT_PRECISION.EXACT,
        entityTag: edgeTag,
        referenceId: String(edge?.id || ""),
        partId: String(edge?.partId || "")
      });
    }

    // 2. 精确端点捕捉（非整圆的起终点）
    if (!isFullCircle) {
      const exactStart = toVec3(params.startPoint);
      const exactEnd = toVec3(params.endPoint);
      const fallbackStart = !exactStart && samples?.length >= 2 ? toVec3(samples[0]) : null;
      const fallbackEnd = !exactEnd && samples?.length >= 2 ? toVec3(samples[samples.length - 1]) : null;
      const startPt = exactStart || fallbackStart;
      const endPt = exactEnd || fallbackEnd;
      if (startPt) {
        candidates.push({
          snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT,
          priority: 1,
          threshold: SNAP_THRESHOLDS_PX.ENDPOINT,
          point: startPt,
          precision: exactStart ? MEASUREMENT_PRECISION.EXACT : MEASUREMENT_PRECISION.APPROXIMATE,
          entityTag: edgeTag,
          referenceId: String(edge?.id || ""),
          partId: String(edge?.partId || "")
        });
      }
      if (endPt) {
        candidates.push({
          snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT,
          priority: 1,
          threshold: SNAP_THRESHOLDS_PX.ENDPOINT,
          point: endPt,
          precision: exactEnd ? MEASUREMENT_PRECISION.EXACT : MEASUREMENT_PRECISION.APPROXIMATE,
          entityTag: edgeTag,
          referenceId: String(edge?.id || ""),
          partId: String(edge?.partId || "")
        });
      }

      // 3. 边中点捕捉
      const exactMid = toVec3(params.midPoint);
      const fallbackMid = !exactMid && samples?.length >= 2
        ? toVec3(samples[Math.floor(samples.length / 2)])
        : null;
      const midPt = exactMid || fallbackMid;
      if (midPt) {
        candidates.push({
          snapKind: MEASUREMENT_SNAP_KIND.MIDPOINT,
          priority: 3,
          threshold: SNAP_THRESHOLDS_PX.MIDPOINT,
          point: midPt,
          precision: exactMid ? MEASUREMENT_PRECISION.EXACT : MEASUREMENT_PRECISION.APPROXIMATE,
          entityTag: edgeTag,
          referenceId: String(edge?.id || ""),
          partId: String(edge?.partId || "")
        });
      }
    }
  }

  // 球面球心 / 圆柱面轴心捕捉
  if (faceReference) {
    const pickData = faceReference.pickData || {};
    const surfaceType = String(pickData.surfaceType || "").trim().toLowerCase();
    const params = pickData.params || {};
    if (surfaceType === "sphere" && toVec3(params.center)) {
      candidates.push({
        snapKind: MEASUREMENT_SNAP_KIND.CENTER,
        priority: 2,
        threshold: SNAP_THRESHOLDS_PX.CENTER,
        point: toVec3(params.center),
        precision: MEASUREMENT_PRECISION.EXACT,
        entityTag: formatEntityTreeTag(faceReference, "face"),
        referenceId: String(faceReference.id || ""),
        partId: String(faceReference.partId || "")
      });
    }
  }

  return candidates;
}

/**
 * 解析当前光标位置的最佳测量捕捉目标。
 */
export function resolveMeasurementSnap({
  cursor,
  projectPoint,
  hitSurfacePoint = null,
  faceReference = null,
  edgeCandidate = null,
  adjacentEdges = [],
  meshTriangleVertices = null,
  snapMode = MEASUREMENT_SNAP_MODE.AUTO,
  getEdgeSamplePoints = null,
  getFaceSamplePoints = null
} = {}) {
  const normalizedHit = toVec3(hitSurfacePoint);
  const candidateEdges = dedupeEdges([
    ...(edgeCandidate?.reference ? [edgeCandidate.reference] : []),
    ...(Array.isArray(adjacentEdges) ? adjacentEdges : [])
  ]);

  // 1. 检查拓扑特征点（端点 > 圆心 > 中点）
  if (cursor && typeof projectPoint === "function" && (candidateEdges.length || faceReference)) {
    const featureCandidates = collectFeaturePointCandidates({
      edges: candidateEdges,
      faceReference,
      getEdgeSamplePoints
    });
    let bestFeature = null;
    for (const item of featureCandidates) {
      const projected = projectPoint(item.point);
      const distPx = screenDistancePx(projected, cursor);
      if (distPx > item.threshold) {
        continue;
      }
      if (
        !bestFeature ||
        item.priority < bestFeature.priority ||
        (item.priority === bestFeature.priority && distPx < bestFeature.distPx)
      ) {
        bestFeature = { ...item, distPx };
      }
    }
    if (bestFeature) {
      return {
        kind: "point",
        snapKind: bestFeature.snapKind,
        entityTag: bestFeature.entityTag || "",
        point: bestFeature.point,
        precision: bestFeature.precision,
        referenceId: bestFeature.referenceId,
        partId: bestFeature.partId,
        screenDistancePx: bestFeature.distPx
      };
    }
  }

  // 2. 自动模式下，优先命中拓扑边，再命中拓扑面
  if (snapMode !== MEASUREMENT_SNAP_MODE.POINT) {
    if (
      edgeCandidate?.reference &&
      (!Number.isFinite(Number(edgeCandidate.screenDistance)) ||
        Number(edgeCandidate.screenDistance) <= SNAP_THRESHOLDS_PX.EDGE)
    ) {
      const samples = typeof getEdgeSamplePoints === "function"
        ? getEdgeSamplePoints(edgeCandidate.reference)
        : [];
      return buildEdgeMeasurementTarget(
        edgeCandidate.reference,
        edgeCandidate.hitPoint || normalizedHit,
        samples
      );
    }

    if (faceReference) {
      const samples = typeof getFaceSamplePoints === "function"
        ? getFaceSamplePoints(faceReference)
        : [];
      return buildFaceMeasurementTarget(faceReference, normalizedHit, samples);
    }
  }

  // 3. 仅点模式或纯网格降级（STL / 3MF / 普通 GLB）：检查命中三角面顶点，再回退到表面命中点
  if (cursor && typeof projectPoint === "function" && Array.isArray(meshTriangleVertices) && meshTriangleVertices.length) {
    let bestVertex = null;
    for (const rawVertex of meshTriangleVertices) {
      const vertex = toVec3(rawVertex);
      if (!vertex) {
        continue;
      }
      const distPx = screenDistancePx(projectPoint(vertex), cursor);
      if (distPx <= SNAP_THRESHOLDS_PX.MESH_VERTEX && (!bestVertex || distPx < bestVertex.distPx)) {
        bestVertex = { point: vertex, distPx };
      }
    }
    if (bestVertex) {
      return {
        kind: "point",
        snapKind: MEASUREMENT_SNAP_KIND.MESH_VERTEX,
        point: bestVertex.point,
        precision: MEASUREMENT_PRECISION.APPROXIMATE,
        referenceId: "",
        partId: ""
      };
    }
  }

  if (normalizedHit) {
    return {
      kind: "point",
      snapKind: MEASUREMENT_SNAP_KIND.SURFACE_POINT,
      point: normalizedHit,
      precision: MEASUREMENT_PRECISION.APPROXIMATE,
      referenceId: String(faceReference?.id || ""),
      partId: String(faceReference?.partId || "")
    };
  }

  return null;
}
