// 纯前端解析几何测量求解引擎（路线 2：基于 GLB STEP_topology 解析元数据）。
//
// 不依赖 React、Three.js 或 DOM，可在 node:test 中直接高速测试。
// 所有输入坐标与计算均在原始 CAD 单位（mm）的双精度浮点空间中执行，避免 float32 网格误差。

export const MEASUREMENT_UNIT = Object.freeze({
  MM: "mm",
  INCH: "in"
});

export const MEASUREMENT_PRECISION = Object.freeze({
  EXACT: "exact",
  APPROXIMATE: "approximate"
});

export const MEASUREMENT_FRAME = Object.freeze({
  ALIGNED: "aligned",
  WORLD: "world"
});

export const MEASUREMENT_DISTANCE_MODE = Object.freeze({
  MIN: "min",
  CENTER: "center",
  MAX: "max"
});

export const MEASUREMENT_SNAP_KIND = Object.freeze({
  ENDPOINT: "endpoint",
  CENTER: "center",
  MIDPOINT: "midpoint",
  EDGE: "edge",
  FACE: "face",
  MESH_VERTEX: "meshVertex",
  SURFACE_POINT: "surfacePoint"
});

export const MM_PER_INCH = 25.4;
const PARALLEL_COS_THRESHOLD = 1 - 1e-5;
const PERPENDICULAR_COS_THRESHOLD = 1e-4;
const EPS = 1e-9;
const ZERO_DISPLAY_EPS = 1e-7;

// ---------- 基础 3D 向量数学 ----------

export function toVec3(value) {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) {
    return null;
  }
  if (value.length < 3) {
    return null;
  }
  const x = Number(value[0]);
  const y = Number(value[1]);
  const z = Number(value[2]);
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
}

export function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vecAdd(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vecScale(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}

export function vecDot(a, b) {
  return (a[0] * b[0]) + (a[1] * b[1]) + (a[2] * b[2]);
}

export function vecCross(a, b) {
  return [
    (a[1] * b[2]) - (a[2] * b[1]),
    (a[2] * b[0]) - (a[0] * b[2]),
    (a[0] * b[1]) - (a[1] * b[0])
  ];
}

export function vecLen(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

export function vecDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function vecNorm(v) {
  const len = vecLen(v);
  if (!Number.isFinite(len) || len <= EPS) {
    return null;
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

function clamp(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}

function cleanZero(v) {
  return Math.abs(v) < ZERO_DISPLAY_EPS ? 0 : v;
}

function angleDegBetweenAxes(axisA, axisB) {
  const d = clamp(Math.abs(vecDot(axisA, axisB)), 0, 1);
  return (Math.acos(d) * 180) / Math.PI;
}

export function projectVectorToFrame(delta, alignmentBasis = null) {
  if (!delta) {
    return null;
  }
  if (
    alignmentBasis &&
    toVec3(alignmentBasis.xAxis) &&
    toVec3(alignmentBasis.yAxis) &&
    toVec3(alignmentBasis.zAxis)
  ) {
    return [
      cleanZero(vecDot(delta, alignmentBasis.xAxis)),
      cleanZero(vecDot(delta, alignmentBasis.yAxis)),
      cleanZero(vecDot(delta, alignmentBasis.zAxis))
    ];
  }
  return [cleanZero(delta[0]), cleanZero(delta[1]), cleanZero(delta[2])];
}

export function projectPointToLine(point, origin, dir) {
  const rel = vecSub(point, origin);
  const t = vecDot(rel, dir);
  const foot = vecAdd(origin, vecScale(dir, t));
  return { foot, t, distance: vecDist(point, foot) };
}

export function projectPointToSegment(point, start, end) {
  const seg = vecSub(end, start);
  const lenSq = vecDot(seg, seg);
  if (lenSq <= EPS * EPS) {
    return { foot: start, t: 0, distance: vecDist(point, start) };
  }
  const t = clamp(vecDot(vecSub(point, start), seg) / lenSq, 0, 1);
  const foot = vecAdd(start, vecScale(seg, t));
  return { foot, t, distance: vecDist(point, foot) };
}

export function projectPointToPlane(point, planeOrigin, planeNormal) {
  const signed = vecDot(vecSub(point, planeOrigin), planeNormal);
  const foot = vecSub(point, vecScale(planeNormal, signed));
  return { foot, signed, distance: Math.abs(signed) };
}

export function closestPointsBetweenLines(originA, dirA, originB, dirB) {
  const w0 = vecSub(originA, originB);
  const b = vecDot(dirA, dirB);
  const d = vecDot(dirA, w0);
  const e = vecDot(dirB, w0);
  const denom = 1 - (b * b);
  if (denom <= 1e-10) {
    // 平行线
    const proj = projectPointToLine(originA, originB, dirB);
    return {
      pointA: originA,
      pointB: proj.foot,
      distance: proj.distance,
      parallel: true
    };
  }
  const sc = ((b * e) - d) / denom;
  const tc = (e - (b * d)) / denom;
  const pointA = vecAdd(originA, vecScale(dirA, sc));
  const pointB = vecAdd(originB, vecScale(dirB, tc));
  return {
    pointA,
    pointB,
    distance: vecDist(pointA, pointB),
    parallel: false
  };
}

export function closestPointsBetweenSegments(a0, a1, b0, b1) {
  const u = vecSub(a1, a0);
  const v = vecSub(b1, b0);
  const w = vecSub(a0, b0);
  const a = vecDot(u, u);
  const b = vecDot(u, v);
  const c = vecDot(v, v);
  const d = vecDot(u, w);
  const e = vecDot(v, w);
  const D = (a * c) - (b * b);
  let sN;
  let sD = D;
  let tN;
  let tD = D;

  if (D < EPS || D <= (1e-12 * a * c)) {
    sN = 0;
    sD = 1;
    tN = e;
    tD = c;
  } else {
    sN = (b * e) - (c * d);
    tN = (a * e) - (b * d);
    if (sN < 0) {
      sN = 0;
      tN = e;
      tD = c;
    } else if (sN > sD) {
      sN = sD;
      tN = e + b;
      tD = c;
    }
  }

  if (tN < 0) {
    tN = 0;
    if (-d < 0) {
      sN = 0;
    } else if (-d > a) {
      sN = sD;
    } else {
      sN = -d;
      sD = a;
    }
  } else if (tN > tD) {
    tN = tD;
    if ((-d + b) < 0) {
      sN = 0;
    } else if ((-d + b) > a) {
      sN = sD;
    } else {
      sN = -d + b;
      sD = a;
    }
  }

  const sc = Math.abs(sN) < EPS ? 0 : sN / sD;
  const tc = Math.abs(tN) < EPS ? 0 : tN / tD;
  const pointA = vecAdd(a0, vecScale(u, sc));
  const pointB = vecAdd(b0, vecScale(v, tc));
  return {
    pointA,
    pointB,
    distance: vecDist(pointA, pointB)
  };
}

function closestPointPairFromSamples(samplesA, samplesB) {
  if (!samplesA?.length || !samplesB?.length) {
    return null;
  }
  // 控制 O(N*M) 成本：每侧最多均匀采样 64 个点
  const strideA = Math.max(1, Math.floor(samplesA.length / 64));
  const strideB = Math.max(1, Math.floor(samplesB.length / 64));
  let bestDistSq = Infinity;
  let bestA = samplesA[0];
  let bestB = samplesB[0];
  for (let i = 0; i < samplesA.length; i += strideA) {
    const pa = samplesA[i];
    for (let j = 0; j < samplesB.length; j += strideB) {
      const pb = samplesB[j];
      const dx = pa[0] - pb[0];
      const dy = pa[1] - pb[1];
      const dz = pa[2] - pb[2];
      const d2 = (dx * dx) + (dy * dy) + (dz * dz);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestA = pa;
        bestB = pb;
      }
    }
  }
  return {
    pointA: bestA,
    pointB: bestB,
    distance: Math.sqrt(bestDistSq)
  };
}

function bboxCorners(bbox) {
  const min = toVec3(bbox?.min);
  const max = toVec3(bbox?.max);
  if (!min || !max) {
    return [];
  }
  return [
    [min[0], min[1], min[2]],
    [min[0], min[1], max[2]],
    [min[0], max[1], min[2]],
    [min[0], max[1], max[2]],
    [max[0], min[1], min[2]],
    [max[0], min[1], max[2]],
    [max[0], max[1], min[2]],
    [max[0], max[1], max[2]]
  ];
}

function estimateCylinderAxialSpan(origin, axis, bbox, params) {
  if (Number.isFinite(Number(params?.axialMin)) && Number.isFinite(Number(params?.axialMax))) {
    const aMin = Number(params.axialMin);
    const aMax = Number(params.axialMax);
    if (aMax >= aMin) {
      return { axialMin: aMin, axialMax: aMax, exact: params?.axialExact !== false };
    }
  }
  const corners = bboxCorners(bbox);
  if (!corners.length) {
    return null;
  }
  let minT = Infinity;
  let maxT = -Infinity;
  for (const corner of corners) {
    const t = vecDot(vecSub(corner, origin), axis);
    if (t < minT) {
      minT = t;
    }
    if (t > maxT) {
      maxT = t;
    }
  }
  return Number.isFinite(minT) && Number.isFinite(maxT)
    ? { axialMin: minT, axialMax: maxT, exact: false }
    : null;
}

// ---------- 目标规范化 ----------

const FULL_CIRCLE_RAD = Math.PI * 2;
const EXACT_FULL_ARC_THRESHOLD_RAD = FULL_CIRCLE_RAD - 1e-3;
const FULL_ARC_THRESHOLD_RAD = (345 * Math.PI) / 180;

function normalizeAngleRad(rad) {
  let a = rad % FULL_CIRCLE_RAD;
  if (a < -Math.PI) {
    a += FULL_CIRCLE_RAD;
  } else if (a >= Math.PI) {
    a -= FULL_CIRCLE_RAD;
  }
  return a;
}

function angleDiffCCW(from, to) {
  let d = (to - from) % FULL_CIRCLE_RAD;
  if (d < 0) {
    d += FULL_CIRCLE_RAD;
  }
  return d;
}

function isAngleInArc(theta, startAngle, spanRad, eps = 1e-4) {
  if (spanRad >= FULL_CIRCLE_RAD - 1e-4) {
    return true;
  }
  const diff = angleDiffCCW(startAngle, theta);
  if (diff <= spanRad + eps) {
    return true;
  }
  return (FULL_CIRCLE_RAD - diff) <= eps;
}

function buildRadialBasis(axis) {
  const uAxis = anyPerpendicularUnit(axis);
  const vAxis = vecNorm(vecCross(axis, uAxis)) || [0, 1, 0];
  return { uAxis, vAxis };
}

function pointAngleInBasis(point, origin, uAxis, vAxis, minRadius = 1e-5) {
  if (!point || !origin) {
    return null;
  }
  const rel = vecSub(point, origin);
  const x = vecDot(rel, uAxis);
  const y = vecDot(rel, vAxis);
  if (Math.hypot(x, y) <= minRadius) {
    return null;
  }
  return Math.atan2(y, x);
}

function pointOnArc3D(origin, arc, radius, theta) {
  const c = Math.cos(theta) * radius;
  const s = Math.sin(theta) * radius;
  return [
    origin[0] + (arc.uAxis[0] * c) + (arc.vAxis[0] * s),
    origin[1] + (arc.uAxis[1] * c) + (arc.vAxis[1] * s),
    origin[2] + (arc.uAxis[2] * c) + (arc.vAxis[2] * s)
  ];
}

function extractCircularArcInfo({
  geomType,
  origin,
  axis,
  radius,
  isFullCircle = false,
  startPoint = null,
  endPoint = null,
  midPoint = null,
  arcAngleDeg = null,
  area = null,
  axialLength = null,
  rawSurfaceCenter = null,
  rawSamplePoints = []
}) {
  const { uAxis, vAxis } = buildRadialBasis(axis);
  const fullResult = {
    uAxis,
    vAxis,
    isFull: true,
    startAngle: 0,
    endAngle: FULL_CIRCLE_RAD,
    spanRad: FULL_CIRCLE_RAD,
    midAngle: 0
  };

  if (isFullCircle) {
    return fullResult;
  }

  // 1. 优先使用后端 OCCT 输出的双精度精确起终中点与包角（circle 边与 cylinder 面通用）
  const aStart = pointAngleInBasis(startPoint, origin, uAxis, vAxis, radius * 1e-4);
  const aEnd = pointAngleInBasis(endPoint, origin, uAxis, vAxis, radius * 1e-4);
  const aMid = pointAngleInBasis(midPoint, origin, uAxis, vAxis, radius * 1e-4);
  if (aStart !== null && aEnd !== null) {
    const ccw = angleDiffCCW(aStart, aEnd);
    let startAngle = aStart;
    let spanRad = ccw;
    if (aMid !== null) {
      const midDiff = angleDiffCCW(aStart, aMid);
      if (midDiff > ccw + 1e-3) {
        startAngle = aEnd;
        spanRad = FULL_CIRCLE_RAD - ccw;
      }
    } else if (Number.isFinite(arcAngleDeg)) {
      const targetRad = (arcAngleDeg * Math.PI) / 180;
      if (Math.abs((FULL_CIRCLE_RAD - ccw) - targetRad) < Math.abs(ccw - targetRad)) {
        startAngle = aEnd;
        spanRad = FULL_CIRCLE_RAD - ccw;
      }
    } else if (ccw > Math.PI) {
      startAngle = aEnd;
      spanRad = FULL_CIRCLE_RAD - ccw;
    }
    if (spanRad > 1e-4 && spanRad < EXACT_FULL_ARC_THRESHOLD_RAD) {
      return {
        uAxis,
        vAxis,
        isFull: false,
        startAngle,
        endAngle: startAngle + spanRad,
        spanRad,
        midAngle: startAngle + (spanRad * 0.5)
      };
    }
    return fullResult;
  }

  if (geomType === "circle") {
    return fullResult;
  }

  // 2. 兜底（无后端 UV 端点时，如合成测试输入）：用网格点或面积+质心反推
  const validAngles = [];
  if (Array.isArray(rawSamplePoints) && rawSamplePoints.length >= 3) {
    const minR = radius * 0.5;
    for (const pt of rawSamplePoints) {
      const ang = pointAngleInBasis(pt, origin, uAxis, vAxis, minR);
      if (ang !== null) {
        validAngles.push(ang);
      }
    }
  }
  if (validAngles.length >= 3) {
    validAngles.sort((x, y) => x - y);
    let maxGap = 0;
    let gapIdx = 0;
    for (let i = 0; i < validAngles.length; i += 1) {
      const next = i + 1 < validAngles.length ? validAngles[i + 1] : (validAngles[0] + FULL_CIRCLE_RAD);
      const gap = next - validAngles[i];
      if (gap > maxGap) {
        maxGap = gap;
        gapIdx = i;
      }
    }
    const spanRad = FULL_CIRCLE_RAD - maxGap;
    if (spanRad > 1e-4 && spanRad < FULL_ARC_THRESHOLD_RAD) {
      const startAngle = gapIdx + 1 < validAngles.length ? validAngles[gapIdx + 1] : validAngles[0];
      return {
        uAxis,
        vAxis,
        isFull: false,
        startAngle,
        endAngle: startAngle + spanRad,
        spanRad,
        midAngle: startAngle + (spanRad * 0.5)
      };
    }
  }

  if (Number.isFinite(area) && Number.isFinite(axialLength) && axialLength > ZERO_DISPLAY_EPS && rawSurfaceCenter) {
    const areaSpanRad = area / (radius * axialLength);
    const centerAngle = pointAngleInBasis(rawSurfaceCenter, origin, uAxis, vAxis, radius * 1e-3);
    if (centerAngle !== null && areaSpanRad > 1e-4 && areaSpanRad < FULL_ARC_THRESHOLD_RAD) {
      const startAngle = normalizeAngleRad(centerAngle - (areaSpanRad * 0.5));
      return {
        uAxis,
        vAxis,
        isFull: false,
        startAngle,
        endAngle: startAngle + areaSpanRad,
        spanRad: areaSpanRad,
        midAngle: startAngle + (areaSpanRad * 0.5)
      };
    }
  }

  return fullResult;
}

function shouldConstrainArc(target) {
  if (!target?.arc || target.arc.isFull) {
    return false;
  }
  // 仅当后端 B-Rep 拓扑验证为闭合 360° 拆分整孔/整圆（isSplitFullHole=true）时按整孔语义计算；
  // 真实半圆特征（腰型孔、键槽、圆角、局部外弧）严格按物理弧域截断。
  return !target.isSplitFullHole;
}

function projectArcToSharedBasis(origin, targetArc, radius, uAxis, vAxis) {
  if (!targetArc || targetArc.isFull) {
    return { isFull: true, startAngle: 0, endAngle: FULL_CIRCLE_RAD, spanRad: FULL_CIRCLE_RAD, midAngle: 0 };
  }
  const pStart = pointOnArc3D(origin, targetArc, radius, targetArc.startAngle);
  const pMid = pointOnArc3D(origin, targetArc, radius, targetArc.midAngle);
  const pEnd = pointOnArc3D(origin, targetArc, radius, targetArc.endAngle);
  const aStart = pointAngleInBasis(pStart, origin, uAxis, vAxis, radius * 1e-4);
  const aMid = pointAngleInBasis(pMid, origin, uAxis, vAxis, radius * 1e-4);
  const aEnd = pointAngleInBasis(pEnd, origin, uAxis, vAxis, radius * 1e-4);
  if (aStart === null || aEnd === null) {
    return { isFull: true, startAngle: 0, endAngle: FULL_CIRCLE_RAD, spanRad: FULL_CIRCLE_RAD, midAngle: 0 };
  }
  const ccw = angleDiffCCW(aStart, aEnd);
  let startAngle = aStart;
  let spanRad = ccw;
  if (aMid !== null && angleDiffCCW(aStart, aMid) > ccw + 1e-3) {
    startAngle = aEnd;
    spanRad = FULL_CIRCLE_RAD - ccw;
  }
  return {
    isFull: false,
    startAngle,
    endAngle: startAngle + spanRad,
    spanRad,
    midAngle: startAngle + (spanRad * 0.5)
  };
}

function findArcOverlapAngle(arcA, arcB) {
  if (arcA.isFull && arcB.isFull) {
    return 0;
  }
  if (arcA.isFull) {
    return arcB.midAngle;
  }
  if (arcB.isFull) {
    return arcA.midAngle;
  }
  const a0 = normalizeAngleRad(arcA.startAngle);
  const b0 = normalizeAngleRad(arcB.startAngle);
  // 展开到 [-π, 3π] 求交区间
  const segsA = [[a0, a0 + arcA.spanRad], [a0 + FULL_CIRCLE_RAD, a0 + arcA.spanRad + FULL_CIRCLE_RAD]];
  const segsB = [[b0, b0 + arcB.spanRad], [b0 + FULL_CIRCLE_RAD, b0 + arcB.spanRad + FULL_CIRCLE_RAD]];
  let bestMid = null;
  let bestLen = -1;
  for (const [sa0, sa1] of segsA) {
    for (const [sb0, sb1] of segsB) {
      const lo = Math.max(sa0, sb0);
      const hi = Math.min(sa1, sb1);
      if (hi >= lo - 1e-4) {
        const len = Math.max(0, hi - lo);
        if (len > bestLen) {
          bestLen = len;
          bestMid = (lo + hi) * 0.5;
        }
      }
    }
  }
  return bestMid;
}

function solvePointToArcExtrema(point3D, baseOrigin, radius, arc) {
  const rel = vecSub(point3D, baseOrigin);
  const px = vecDot(rel, arc.uAxis);
  const py = vecDot(rel, arc.vAxis);
  const candidates = [];
  if (arc.isFull) {
    const rLen = Math.hypot(px, py);
    const theta = rLen > 1e-9 ? Math.atan2(py, px) : 0;
    candidates.push(theta, theta + Math.PI);
  } else {
    candidates.push(arc.startAngle, arc.endAngle);
    const rLen = Math.hypot(px, py);
    if (rLen > 1e-9) {
      const thetaNear = Math.atan2(py, px);
      const thetaFar = thetaNear + Math.PI;
      if (isAngleInArc(thetaNear, arc.startAngle, arc.spanRad)) {
        candidates.push(thetaNear);
      }
      if (isAngleInArc(thetaFar, arc.startAngle, arc.spanRad)) {
        candidates.push(thetaFar);
      }
    } else {
      candidates.push(arc.midAngle);
    }
  }
  let bestMin = null;
  let bestMax = null;
  for (const theta of candidates) {
    const pt = pointOnArc3D(baseOrigin, arc, radius, theta);
    const dist = vecDist(point3D, pt);
    if (!bestMin || dist < bestMin.distance) {
      bestMin = { point: pt, distance: dist, theta };
    }
    if (!bestMax || dist > bestMax.distance) {
      bestMax = { point: pt, distance: dist, theta };
    }
  }
  return { min: bestMin, max: bestMax };
}

function solveArcToPlaneExtrema(baseOrigin, radius, arc, planeOrigin, planeNormal) {
  const s0 = vecDot(vecSub(baseOrigin, planeOrigin), planeNormal);
  const nx = vecDot(planeNormal, arc.uAxis);
  const ny = vecDot(planeNormal, arc.vAxis);
  const nLen = Math.hypot(nx, ny);
  const thetaN = nLen > 1e-9 ? Math.atan2(ny, nx) : 0;
  const candidates = [];
  if (arc.isFull) {
    candidates.push(thetaN, thetaN + Math.PI);
    if (nLen > 1e-9 && Math.abs(s0) <= radius * nLen) {
      const delta = Math.acos(clamp(-s0 / (radius * nLen), -1, 1));
      candidates.push(thetaN + delta, thetaN - delta);
    }
  } else {
    candidates.push(arc.startAngle, arc.endAngle);
    if (isAngleInArc(thetaN, arc.startAngle, arc.spanRad)) {
      candidates.push(thetaN);
    }
    if (isAngleInArc(thetaN + Math.PI, arc.startAngle, arc.spanRad)) {
      candidates.push(thetaN + Math.PI);
    }
    if (nLen > 1e-9 && Math.abs(s0) <= radius * nLen) {
      const delta = Math.acos(clamp(-s0 / (radius * nLen), -1, 1));
      if (isAngleInArc(thetaN + delta, arc.startAngle, arc.spanRad)) {
        candidates.push(thetaN + delta);
      }
      if (isAngleInArc(thetaN - delta, arc.startAngle, arc.spanRad)) {
        candidates.push(thetaN - delta);
      }
    }
  }
  let bestMin = null;
  let bestMax = null;
  for (const theta of candidates) {
    const pt = pointOnArc3D(baseOrigin, arc, radius, theta);
    const proj = projectPointToPlane(pt, planeOrigin, planeNormal);
    if (!bestMin || proj.distance < bestMin.distance) {
      bestMin = { point: pt, foot: proj.foot, distance: proj.distance };
    }
    if (!bestMax || proj.distance > bestMax.distance) {
      bestMax = { point: pt, foot: proj.foot, distance: proj.distance };
    }
  }
  return { min: bestMin, max: bestMax };
}

function solveCircularArcPairExtrema(axisPointA, r1, arc1Raw, axisPointB, r2, arc2Raw, axis) {
  const { uAxis, vAxis } = buildRadialBasis(axis);
  const arcA = projectArcToSharedBasis(axisPointA, arc1Raw, r1, uAxis, vAxis);
  const arcB = projectArcToSharedBasis(axisPointB, arc2Raw, r2, uAxis, vAxis);
  const basisArc = { uAxis, vAxis };

  const relB = vecSub(axisPointB, axisPointA);
  const bx = vecDot(relB, uAxis);
  const by = vecDot(relB, vAxis);
  const d = Math.hypot(bx, by);

  const pairs = [];
  const pushPair = (angA, angB) => {
    if (
      (arcA.isFull || isAngleInArc(angA, arcA.startAngle, arcA.spanRad)) &&
      (arcB.isFull || isAngleInArc(angB, arcB.startAngle, arcB.spanRad))
    ) {
      pairs.push([angA, angB]);
    }
  };

  const endsA = arcA.isFull ? [] : [arcA.startAngle, arcA.endAngle];
  const endsB = arcB.isFull ? [] : [arcB.startAngle, arcB.endAngle];

  // 1. 端点对端点（4 组）
  for (const aAng of endsA) {
    for (const bAng of endsB) {
      pairs.push([aAng, bAng]);
    }
  }

  // 2. 同轴特殊情况：重叠角（最小径向距）与对径角（最大跨度）
  if (d <= 1e-6) {
    const overlap = findArcOverlapAngle(arcA, arcB);
    if (overlap !== null) {
      pushPair(overlap, overlap);
    }
    const shiftedB = arcB.isFull
      ? arcB
      : { ...arcB, startAngle: arcB.startAngle + Math.PI, endAngle: arcB.endAngle + Math.PI, midAngle: arcB.midAngle + Math.PI };
    const antipodal = findArcOverlapAngle(arcA, shiftedB);
    if (antipodal !== null) {
      pushPair(antipodal, antipodal + Math.PI);
    }
  } else {
    // 3. 连心线交点（内点驻点）
    const dirAB = Math.atan2(by, bx);
    for (const aAng of [dirAB, dirAB + Math.PI]) {
      for (const bAng of [dirAB, dirAB + Math.PI]) {
        pushPair(aAng, bAng);
      }
    }
    // 4. 两圆交点（零距离奇点）
    if (d <= r1 + r2 + 1e-6 && d >= Math.abs(r1 - r2) - 1e-6) {
      const cosAlpha = clamp(((d * d) + (r1 * r1) - (r2 * r2)) / (2 * d * r1), -1, 1);
      const alpha = Math.acos(cosAlpha);
      for (const sign of [1, -1]) {
        const angA = dirAB + (sign * alpha);
        const ix = r1 * Math.cos(angA);
        const iy = r1 * Math.sin(angA);
        const angB = Math.atan2(iy - by, ix - bx);
        pushPair(angA, angB);
      }
    }
  }

  // 5. 边界驻点：A 端点到 B 弧的最近/最远点，以及 B 端点到 A 弧的最近/最远点
  for (const aAng of endsA) {
    const ax = r1 * Math.cos(aAng);
    const ay = r1 * Math.sin(aAng);
    const dx = ax - bx;
    const dy = ay - by;
    if (Math.hypot(dx, dy) > 1e-7) {
      const bNear = Math.atan2(dy, dx);
      pushPair(aAng, bNear);
      pushPair(aAng, bNear + Math.PI);
    } else {
      pushPair(aAng, arcB.midAngle);
    }
  }
  for (const bAng of endsB) {
    const px = bx + (r2 * Math.cos(bAng));
    const py = by + (r2 * Math.sin(bAng));
    if (Math.hypot(px, py) > 1e-7) {
      const aNear = Math.atan2(py, px);
      pushPair(aNear, bAng);
      pushPair(aNear + Math.PI, bAng);
    } else {
      pushPair(arcA.midAngle, bAng);
    }
  }

  if (!pairs.length) {
    pairs.push([arcA.midAngle, arcB.midAngle]);
  }

  let bestMin = null;
  let bestMax = null;
  for (const [angA, angB] of pairs) {
    const ptA = pointOnArc3D(axisPointA, basisArc, r1, angA);
    const ptB = pointOnArc3D(axisPointB, basisArc, r2, angB);
    const dist = cleanZero(vecDist(ptA, ptB));
    if (!bestMin || dist < bestMin.distance) {
      bestMin = { ptA, ptB, distance: dist };
    }
    if (!bestMax || dist > bestMax.distance) {
      bestMax = { ptA, ptB, distance: dist };
    }
  }
  return { min: bestMin, max: bestMax };
}

function normalizeMeasurementTarget(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const kind = String(raw.kind || "").trim().toLowerCase();
  const snapKind = String(raw.snapKind || kind || MEASUREMENT_SNAP_KIND.SURFACE_POINT);
  const hitPoint = toVec3(raw.point) || toVec3(raw.hitPoint) || toVec3(raw.center) || null;
  const params = raw.params && typeof raw.params === "object" ? raw.params : {};
  const samplePoints = Array.isArray(raw.samplePoints)
    ? raw.samplePoints.map(toVec3).filter(Boolean)
    : [];
  const basePrecision = raw.precision === MEASUREMENT_PRECISION.APPROXIMATE
    ? MEASUREMENT_PRECISION.APPROXIMATE
    : MEASUREMENT_PRECISION.EXACT;

  const entityTag = String(raw.entityTag || "").trim();

  if (kind === "point") {
    if (!hitPoint) {
      return null;
    }
    const isApprox = raw.precision === MEASUREMENT_PRECISION.APPROXIMATE ||
      snapKind === MEASUREMENT_SNAP_KIND.SURFACE_POINT ||
      snapKind === MEASUREMENT_SNAP_KIND.MESH_VERTEX;
    return {
      kind: "point",
      geomType: "point",
      snapKind,
      entityTag,
      label: raw.label || (
        snapKind === MEASUREMENT_SNAP_KIND.CENTER
          ? "圆心"
          : snapKind === MEASUREMENT_SNAP_KIND.ENDPOINT
            ? "端点"
            : snapKind === MEASUREMENT_SNAP_KIND.MIDPOINT
              ? "中点"
              : snapKind === MEASUREMENT_SNAP_KIND.MESH_VERTEX
                ? "网格顶点"
                : "表面点"
      ),
      referenceId: raw.referenceId || "",
      partId: raw.partId || "",
      point: hitPoint,
      precision: isApprox ? MEASUREMENT_PRECISION.APPROXIMATE : MEASUREMENT_PRECISION.EXACT,
      samplePoints: [hitPoint]
    };
  }

  if (kind === "edge") {
    const curveType = String(raw.curveType || "").trim().toLowerCase();
    const startPoint = toVec3(params.startPoint) || (samplePoints.length >= 2 ? samplePoints[0] : null);
    const endPoint = toVec3(params.endPoint) || (samplePoints.length >= 2 ? samplePoints[samplePoints.length - 1] : null);
    const midPoint = toVec3(params.midPoint) || toVec3(raw.center) || (
      startPoint && endPoint ? vecScale(vecAdd(startPoint, endPoint), 0.5) : hitPoint
    );
    const hasExactEndpoints = Boolean(toVec3(params.startPoint) && toVec3(params.endPoint));

    if (curveType === "line") {
      const origin = toVec3(params.origin) || startPoint || hitPoint;
      const direction = vecNorm(toVec3(params.direction) || (startPoint && endPoint ? vecSub(endPoint, startPoint) : null));
      const length = hasExactEndpoints
        ? vecDist(startPoint, endPoint)
        : (Number.isFinite(Number(raw.length)) ? Number(raw.length) : (startPoint && endPoint ? vecDist(startPoint, endPoint) : null));
      if (origin && direction) {
        return {
          kind: "edge",
          geomType: "line",
          snapKind,
          entityTag,
          label: raw.label || "直线边",
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || midPoint || origin,
          origin,
          direction,
          startPoint,
          endPoint,
          midPoint,
          length,
          dihedralDeg: Number.isFinite(Number(raw.dihedralDeg)) ? Number(raw.dihedralDeg) : null,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [startPoint, midPoint, endPoint].filter(Boolean)
        };
      }
    }

    if (curveType === "circle") {
      const center = toVec3(params.center);
      const axis = vecNorm(toVec3(params.axis));
      const radius = Number(params.radius);
      if (center && axis && Number.isFinite(radius) && radius > 0) {
        const arcAngleDeg = Number.isFinite(Number(params.arcAngleDeg)) ? Number(params.arcAngleDeg) : null;
        const isFullCircle = params.isFullCircle === true ||
          raw.closed === true ||
          (arcAngleDeg !== null && Math.abs(arcAngleDeg - 360) < 0.05);
        const length = Number.isFinite(Number(raw.length))
          ? Number(raw.length)
          : (arcAngleDeg !== null ? radius * ((arcAngleDeg * Math.PI) / 180) : (isFullCircle ? 2 * Math.PI * radius : null));
        const isSplitFullHole = params.isSplitFullHole === true;
        const arc = extractCircularArcInfo({
          geomType: "circle",
          origin: center,
          axis,
          radius,
          isFullCircle,
          startPoint,
          endPoint,
          midPoint,
          arcAngleDeg
        });
        return {
          kind: "edge",
          geomType: "circle",
          snapKind,
          entityTag,
          label: raw.label || (isFullCircle || isSplitFullHole ? "整圆边" : "圆弧边"),
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || midPoint || center,
          center,
          origin: center,
          axis,
          radius,
          arc,
          startPoint,
          endPoint,
          midPoint,
          arcAngleDeg,
          isFullCircle,
          isSplitFullHole,
          length,
          dihedralDeg: Number.isFinite(Number(raw.dihedralDeg)) ? Number(raw.dihedralDeg) : null,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [startPoint, midPoint, endPoint, center].filter(Boolean)
        };
      }
    }

    if (curveType === "ellipse") {
      const center = toVec3(params.center);
      const axis = vecNorm(toVec3(params.axis));
      const majorRadius = Number(params.majorRadius);
      const minorRadius = Number(params.minorRadius);
      if (center && axis && Number.isFinite(majorRadius) && Number.isFinite(minorRadius)) {
        return {
          kind: "edge",
          geomType: "ellipse",
          snapKind,
          entityTag,
          label: raw.label || "椭圆边",
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || midPoint || center,
          center,
          origin: center,
          axis,
          majorRadius,
          minorRadius,
          startPoint,
          endPoint,
          midPoint,
          length: Number.isFinite(Number(raw.length)) ? Number(raw.length) : null,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [startPoint, midPoint, endPoint, center].filter(Boolean)
        };
      }
    }

    return {
      kind: "edge",
      geomType: "curve",
      curveType: curveType || "curve",
      snapKind,
      entityTag,
      label: raw.label || "曲线边",
      referenceId: raw.referenceId || "",
      partId: raw.partId || "",
      point: hitPoint || midPoint || startPoint || [0, 0, 0],
      startPoint,
      endPoint,
      midPoint,
      length: Number.isFinite(Number(raw.length)) ? Number(raw.length) : null,
      precision: basePrecision,
      samplePoints: samplePoints.length ? samplePoints : [startPoint, midPoint, endPoint].filter(Boolean)
    };
  }

  if (kind === "face") {
    const surfaceType = String(raw.surfaceType || "").trim().toLowerCase();
    const area = Number.isFinite(Number(raw.area)) ? Number(raw.area) : null;
    const center = toVec3(raw.center) || hitPoint;
    const bbox = raw.bbox || null;

    if (surfaceType === "plane") {
      const origin = toVec3(params.origin) || center || hitPoint;
      const normal = vecNorm(toVec3(raw.normal) || toVec3(params.axis));
      if (origin && normal) {
        return {
          kind: "face",
          geomType: "plane",
          snapKind,
          entityTag,
          label: raw.label || "平面",
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || center || origin,
          origin,
          normal,
          center: center || origin,
          area,
          bbox,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [center || origin, ...bboxCorners(bbox)]
        };
      }
    }

    if (surfaceType === "cylinder") {
      const origin = toVec3(params.origin);
      const axis = vecNorm(toVec3(params.axis));
      const radius = Number(params.radius);
      if (origin && axis && Number.isFinite(radius) && radius > 0) {
        const axialSpan = estimateCylinderAxialSpan(origin, axis, bbox, params);
        const axialCenter = axialSpan
          ? vecAdd(origin, vecScale(axis, (axialSpan.axialMin + axialSpan.axialMax) * 0.5))
          : (center ? projectPointToLine(center, origin, axis).foot : origin);
        const axialLength = axialSpan ? Math.max(0, axialSpan.axialMax - axialSpan.axialMin) : null;
        const arcAngleDeg = Number.isFinite(Number(params.arcAngleDeg)) ? Number(params.arcAngleDeg) : null;
        const isFullCylParam = params.isFullCircle === true ||
          (arcAngleDeg !== null && Math.abs(arcAngleDeg - 360) < 0.05);
        const isSplitFullHole = params.isSplitFullHole === true;
        const arc = extractCircularArcInfo({
          geomType: "cylinder",
          origin: axialCenter,
          axis,
          radius,
          isFullCircle: isFullCylParam,
          startPoint: toVec3(params.startPoint),
          midPoint: toVec3(params.midPoint),
          endPoint: toVec3(params.endPoint),
          arcAngleDeg,
          area,
          axialLength,
          rawSurfaceCenter: toVec3(raw.center),
          rawSamplePoints: samplePoints
        });
        return {
          kind: "face",
          geomType: "cylinder",
          snapKind,
          entityTag,
          label: raw.label || "圆柱面",
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || center || axialCenter,
          origin,
          center: axialCenter,
          surfaceCenter: toVec3(raw.center) || null,
          axis,
          radius,
          arc,
          arcAngleDeg,
          isFullCircle: arc.isFull,
          isSplitFullHole,
          axialMin: axialSpan ? axialSpan.axialMin : null,
          axialMax: axialSpan ? axialSpan.axialMax : null,
          axialLengthExact: axialSpan ? axialSpan.exact : false,
          axialLength,
          area,
          bbox,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [axialCenter, ...bboxCorners(bbox)]
        };
      }
    }

    if (surfaceType === "cone") {
      const origin = toVec3(params.origin) || center;
      const axis = vecNorm(toVec3(params.axis));
      const semiAngleRad = Number(params.semiAngleRad);
      if (origin && axis && Number.isFinite(semiAngleRad)) {
        return {
          kind: "face",
          geomType: "cone",
          snapKind,
          entityTag,
          label: raw.label || "圆锥面",
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || center || origin,
          origin,
          center: center || origin,
          axis,
          semiAngleDeg: (Math.abs(semiAngleRad) * 180) / Math.PI,
          refRadius: Number.isFinite(Number(params.refRadius)) ? Number(params.refRadius) : null,
          apex: toVec3(params.apex),
          area,
          bbox,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [center || origin, ...bboxCorners(bbox)]
        };
      }
    }

    if (surfaceType === "sphere") {
      const sphereCenter = toVec3(params.center) || center;
      const radius = Number(params.radius);
      if (sphereCenter && Number.isFinite(radius) && radius > 0) {
        return {
          kind: "face",
          geomType: "sphere",
          snapKind,
          entityTag,
          label: raw.label || "球面",
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || sphereCenter,
          center: sphereCenter,
          origin: sphereCenter,
          radius,
          area,
          bbox,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [sphereCenter]
        };
      }
    }

    if (surfaceType === "torus") {
      const torusCenter = toVec3(params.center) || center;
      const axis = vecNorm(toVec3(params.axis));
      const majorRadius = Number(params.majorRadius);
      const minorRadius = Number(params.minorRadius);
      if (torusCenter && axis && Number.isFinite(majorRadius) && Number.isFinite(minorRadius)) {
        return {
          kind: "face",
          geomType: "torus",
          snapKind,
          entityTag,
          label: raw.label || "圆环面",
          referenceId: raw.referenceId || "",
          partId: raw.partId || "",
          point: hitPoint || center || torusCenter,
          center: torusCenter,
          origin: torusCenter,
          axis,
          majorRadius,
          minorRadius,
          area,
          bbox,
          precision: basePrecision,
          samplePoints: samplePoints.length ? samplePoints : [center || torusCenter, ...bboxCorners(bbox)]
        };
      }
    }

    return {
      kind: "face",
      geomType: "surface",
      surfaceType: surfaceType || "surface",
      snapKind,
      entityTag,
      label: raw.label || (surfaceType.includes("spline") ? "自由曲面" : "曲面"),
      referenceId: raw.referenceId || "",
      partId: raw.partId || "",
      point: hitPoint || center || [0, 0, 0],
      center: center || hitPoint || [0, 0, 0],
      normal: vecNorm(toVec3(raw.normal)),
      area,
      bbox,
      precision: basePrecision,
      samplePoints: samplePoints.length ? samplePoints : [center || hitPoint, ...bboxCorners(bbox)].filter(Boolean)
    };
  }

  return null;
}

export { normalizeMeasurementTarget };

// ---------- 辅助构建指标 ----------

function metric(key, label, value, valueType, extra = {}) {
  return {
    key,
    label,
    value: typeof value === "number" ? cleanZero(value) : value,
    valueType,
    precision: extra.precision || MEASUREMENT_PRECISION.EXACT,
    ...(extra.prefix ? { prefix: extra.prefix } : {})
  };
}

function deltaMetrics(delta, alignmentBasis, precision) {
  const projected = projectVectorToFrame(delta, alignmentBasis);
  if (!projected) {
    return [];
  }
  return [
    metric("dx", "dx", Math.abs(projected[0]), "length", { precision }),
    metric("dy", "dy", Math.abs(projected[1]), "length", { precision }),
    metric("dz", "dz", Math.abs(projected[2]), "length", { precision })
  ];
}

function anyPerpendicularUnit(axis) {
  const candidate = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return vecNorm(vecCross(axis, candidate)) || [1, 0, 0];
}

function normalizeDistanceMode(mode) {
  if (mode === MEASUREMENT_DISTANCE_MODE.MIN || mode === MEASUREMENT_DISTANCE_MODE.MAX) {
    return mode;
  }
  return MEASUREMENT_DISTANCE_MODE.CENTER;
}

function resolveFrameAxes(alignmentBasis) {
  if (
    alignmentBasis &&
    toVec3(alignmentBasis.xAxis) &&
    toVec3(alignmentBasis.yAxis) &&
    toVec3(alignmentBasis.zAxis)
  ) {
    return {
      xAxis: alignmentBasis.xAxis,
      yAxis: alignmentBasis.yAxis,
      zAxis: alignmentBasis.zAxis
    };
  }
  return {
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    zAxis: [0, 0, 1]
  };
}

/**
 * 构建 MISUMI meviy 风格的红(X)/绿(Y)/蓝(Z) 3D 正交轴向分量折线。
 * 当 anchorA -> anchorB 仅沿单一坐标轴时省略重叠折线，保持画面整洁。
 */
export function buildComponentSegments(anchorA, anchorB, alignmentBasis = null) {
  if (!anchorA || !anchorB) {
    return [];
  }
  const delta = vecSub(anchorB, anchorA);
  const { xAxis, yAxis, zAxis } = resolveFrameAxes(alignmentBasis);
  const dx = vecDot(delta, xAxis);
  const dy = vecDot(delta, yAxis);
  const dz = vecDot(delta, zAxis);
  const nonZeroCount = (Math.abs(dx) > 1e-4 ? 1 : 0) +
    (Math.abs(dy) > 1e-4 ? 1 : 0) +
    (Math.abs(dz) > 1e-4 ? 1 : 0);
  if (nonZeroCount < 2) {
    return [];
  }
  const segments = [];
  let cursor = anchorA;
  if (Math.abs(dx) > 1e-4) {
    const next = vecAdd(cursor, vecScale(xAxis, dx));
    segments.push({ axis: "x", label: "dx", from: cursor, to: next, value: Math.abs(dx) });
    cursor = next;
  }
  if (Math.abs(dy) > 1e-4) {
    const next = vecAdd(cursor, vecScale(yAxis, dy));
    segments.push({ axis: "y", label: "dy", from: cursor, to: next, value: Math.abs(dy) });
    cursor = next;
  }
  if (Math.abs(dz) > 1e-4) {
    const next = vecAdd(cursor, vecScale(zAxis, dz));
    segments.push({ axis: "z", label: "dz", from: cursor, to: next, value: Math.abs(dz) });
  }
  return segments;
}

/**
 * 计算两个非平行平面的 3D 交线段（用于 meviy 风格两面夹角绿色交线展示）。
 */
function computePlaneIntersectionSegment(planeA, planeB) {
  const n1 = planeA.normal;
  const n2 = planeB.normal;
  const dir = vecNorm(vecCross(n1, n2));
  if (!dir) {
    return null;
  }
  // 解 n1·p = d1, n2·p = d2, dir·p = 0
  const d1 = vecDot(n1, planeA.origin);
  const d2 = vecDot(n2, planeB.origin);
  const n1DotN2 = vecDot(n1, n2);
  const denom = 1 - (n1DotN2 * n1DotN2);
  if (denom <= 1e-10) {
    return null;
  }
  const c1 = (d1 - (n1DotN2 * d2)) / denom;
  const c2 = (d2 - (n1DotN2 * d1)) / denom;
  const lineOrigin = vecAdd(vecScale(n1, c1), vecScale(n2, c2));

  // 用两面的采样点投影到交线上确定合适长度；无采样点时按中心距给一个合理段长
  const samples = [...(planeA.samplePoints || []), ...(planeB.samplePoints || [])];
  let minT = Infinity;
  let maxT = -Infinity;
  for (const pt of samples) {
    const t = vecDot(vecSub(pt, lineOrigin), dir);
    if (t < minT) {
      minT = t;
    }
    if (t > maxT) {
      maxT = t;
    }
  }
  if (!Number.isFinite(minT) || !Number.isFinite(maxT) || (maxT - minT) < 1e-3) {
    const mid = vecScale(vecAdd(planeA.center || planeA.origin, planeB.center || planeB.origin), 0.5);
    const midT = vecDot(vecSub(mid, lineOrigin), dir);
    const halfSpan = Math.max(5, vecDist(planeA.center || planeA.origin, planeB.center || planeB.origin) * 0.5);
    minT = midT - halfSpan;
    maxT = midT + halfSpan;
  }
  return [
    vecAdd(lineOrigin, vecScale(dir, minT)),
    vecAdd(lineOrigin, vecScale(dir, maxT))
  ];
}

// ---------- 单实体测量 ----------

export function measureSingleTarget(rawTarget, { alignmentBasis = null } = {}) {
  const target = normalizeMeasurementTarget(rawTarget);
  if (!target) {
    return null;
  }

  if (target.geomType === "point") {
    const coord = projectVectorToFrame(target.point, alignmentBasis);
    const primary = metric("coord", "坐标", coord, "point", { precision: target.precision });
    return {
      mode: "single",
      kind: "point",
      title: target.label,
      precision: target.precision,
      primary,
      metrics: [
        metric("x", "X", coord[0], "length", { precision: target.precision }),
        metric("y", "Y", coord[1], "length", { precision: target.precision }),
        metric("z", "Z", coord[2], "length", { precision: target.precision })
      ],
      geometry: {
        type: "point",
        anchor: target.point
      },
      targets: [target]
    };
  }

  if (target.geomType === "line") {
    const hasLength = Number.isFinite(target.length);
    const primary = hasLength
      ? metric("length", "长度", target.length, "length", { precision: target.precision })
      : metric("point", "坐标", projectVectorToFrame(target.point, alignmentBasis), "point", { precision: target.precision });
    const metrics = [];
    if (hasLength) {
      metrics.push(primary);
    }
    if (target.startPoint && target.endPoint) {
      metrics.push(...deltaMetrics(vecSub(target.endPoint, target.startPoint), alignmentBasis, target.precision));
    }
    if (Number.isFinite(target.dihedralDeg)) {
      metrics.push(metric("dihedral", "二面角", target.dihedralDeg, "angle", { precision: target.precision }));
    }
    return {
      mode: "single",
      kind: "length",
      title: target.label,
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: target.startPoint && target.endPoint ? "distance" : "point",
        anchorA: target.startPoint || target.point,
        anchorB: target.endPoint || target.point,
        anchor: target.midPoint || target.point
      },
      targets: [target]
    };
  }

  if (target.geomType === "circle") {
    const diameter = target.radius * 2;
    const isFull = target.isFullCircle || target.isSplitFullHole;
    const primary = isFull
      ? metric("diameter", "直径", diameter, "length", { prefix: "Ø", precision: target.precision })
      : metric("radius", "半径", target.radius, "length", { prefix: "R", precision: target.precision });
    const radialDir = target.midPoint
      ? (vecNorm(vecSub(target.midPoint, target.center)) || anyPerpendicularUnit(target.axis))
      : anyPerpendicularUnit(target.axis);
    const rimPoint = vecAdd(target.center, vecScale(radialDir, target.radius));
    const oppositeRim = vecSub(target.center, vecScale(radialDir, target.radius));
    const centerCoord = projectVectorToFrame(target.center, alignmentBasis);
    const metrics = [
      metric("diameter", "直径", diameter, "length", { prefix: "Ø", precision: target.precision }),
      metric("radius", "半径", target.radius, "length", { prefix: "R", precision: target.precision })
    ];
    if (Number.isFinite(target.length)) {
      metrics.push(metric("arcLength", target.isFullCircle ? "周长" : "弧长", target.length, "length", { precision: target.precision }));
    }
    if (!target.isFullCircle && Number.isFinite(target.arcAngleDeg)) {
      metrics.push(metric("arcAngle", "圆弧包角", target.arcAngleDeg, "angle", { precision: target.precision }));
    }
    metrics.push(metric("center", "圆心", centerCoord, "point", { precision: target.precision }));
    return {
      mode: "single",
      kind: isFull ? "diameter" : "radius",
      title: isFull ? "圆" : "圆弧",
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: isFull ? "diameter" : "radius",
        anchorA: isFull ? oppositeRim : target.center,
        anchorB: rimPoint,
        anchor: target.center,
        centerPoint: target.center
      },
      targets: [target]
    };
  }

  if (target.geomType === "cylinder") {
    const diameter = target.radius * 2;
    const isPartialArc = Boolean(target.arc && !target.arc.isFull && !target.isSplitFullHole);
    const primary = isPartialArc
      ? metric("radius", "半径", target.radius, "length", { prefix: "R", precision: target.precision })
      : metric("diameter", "直径", diameter, "length", { prefix: "Ø", precision: target.precision });
    const midAngle = target.arc ? target.arc.midAngle : 0;
    const rimB = target.arc
      ? pointOnArc3D(target.center, target.arc, target.radius, midAngle)
      : vecAdd(target.center, vecScale(anyPerpendicularUnit(target.axis), target.radius));
    const rimA = target.arc
      ? pointOnArc3D(target.center, target.arc, target.radius, midAngle + Math.PI)
      : vecSub(target.center, vecScale(anyPerpendicularUnit(target.axis), target.radius));
    const axisLine = Number.isFinite(target.axialMin) && Number.isFinite(target.axialMax)
      ? [
        vecAdd(target.origin, vecScale(target.axis, target.axialMin)),
        vecAdd(target.origin, vecScale(target.axis, target.axialMax))
      ]
      : null;
    const metrics = [
      metric("diameter", "直径", diameter, "length", { prefix: "Ø", precision: target.precision }),
      metric("radius", "半径", target.radius, "length", { prefix: "R", precision: target.precision })
    ];
    if (isPartialArc && target.arc) {
      metrics.push(metric("arcAngle", "圆弧包角", (target.arc.spanRad * 180) / Math.PI, "angle", { precision: target.precision }));
    }
    if (Number.isFinite(target.axialLength) && target.axialLength > ZERO_DISPLAY_EPS) {
      metrics.push(metric("axialLength", "轴向长度/孔深", target.axialLength, "length", {
        precision: target.axialLengthExact ? MEASUREMENT_PRECISION.EXACT : MEASUREMENT_PRECISION.APPROXIMATE
      }));
    }
    if (Number.isFinite(target.area)) {
      metrics.push(metric("area", "面积", target.area, "area", { precision: target.precision }));
    }
    metrics.push(metric("center", "轴心", projectVectorToFrame(target.center, alignmentBasis), "point", { precision: target.precision }));
    return {
      mode: "single",
      kind: isPartialArc ? "radius" : "diameter",
      title: isPartialArc ? "圆柱弧面" : "圆柱面",
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: isPartialArc ? "radius" : "diameter",
        anchorA: isPartialArc ? target.center : rimA,
        anchorB: rimB,
        anchor: isPartialArc ? vecScale(vecAdd(target.center, rimB), 0.5) : target.center,
        centerPoint: target.center,
        axisLine
      },
      targets: [target]
    };
  }

  if (target.geomType === "plane") {
    const hasArea = Number.isFinite(target.area);
    const primary = hasArea
      ? metric("area", "面积", target.area, "area", { precision: target.precision })
      : metric("center", "中心", projectVectorToFrame(target.center, alignmentBasis), "point", { precision: target.precision });
    const metrics = [];
    if (hasArea) {
      metrics.push(primary);
    }
    metrics.push(metric("center", "中心", projectVectorToFrame(target.center, alignmentBasis), "point", { precision: target.precision }));
    return {
      mode: "single",
      kind: "area",
      title: "平面",
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: "point",
        anchor: target.point || target.center
      },
      targets: [target]
    };
  }

  if (target.geomType === "cone") {
    const fullAngle = target.semiAngleDeg * 2;
    const primary = metric("fullAngle", "全锥角", fullAngle, "angle", { precision: target.precision });
    const metrics = [
      primary,
      metric("semiAngle", "半锥角", target.semiAngleDeg, "angle", { precision: target.precision })
    ];
    if (Number.isFinite(target.refRadius) && target.refRadius > 0) {
      metrics.push(metric("refDiameter", "参考直径", target.refRadius * 2, "length", { prefix: "Ø", precision: target.precision }));
    }
    if (target.apex) {
      metrics.push(metric("apex", "锥顶", projectVectorToFrame(target.apex, alignmentBasis), "point", { precision: target.precision }));
    }
    if (Number.isFinite(target.area)) {
      metrics.push(metric("area", "面积", target.area, "area", { precision: target.precision }));
    }
    return {
      mode: "single",
      kind: "cone",
      title: "圆锥面",
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: "point",
        anchor: target.point || target.center
      },
      targets: [target]
    };
  }

  if (target.geomType === "sphere") {
    const primary = metric("diameter", "球径", target.radius * 2, "length", { prefix: "SØ", precision: target.precision });
    const metrics = [
      primary,
      metric("radius", "球半径", target.radius, "length", { prefix: "SR", precision: target.precision }),
      metric("center", "球心", projectVectorToFrame(target.center, alignmentBasis), "point", { precision: target.precision })
    ];
    if (Number.isFinite(target.area)) {
      metrics.push(metric("area", "面积", target.area, "area", { precision: target.precision }));
    }
    const radialDir = vecNorm(vecSub(target.point, target.center)) || [1, 0, 0];
    return {
      mode: "single",
      kind: "sphere",
      title: "球面",
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: "radius",
        anchorA: target.center,
        anchorB: vecAdd(target.center, vecScale(radialDir, target.radius)),
        anchor: target.center,
        centerPoint: target.center
      },
      targets: [target]
    };
  }

  if (target.geomType === "torus") {
    const primary = metric("minorRadius", "圆角半径", target.minorRadius, "length", { prefix: "R", precision: target.precision });
    const metrics = [
      primary,
      metric("majorRadius", "主半径", target.majorRadius, "length", { prefix: "R", precision: target.precision }),
      metric("center", "中心", projectVectorToFrame(target.center, alignmentBasis), "point", { precision: target.precision })
    ];
    if (Number.isFinite(target.area)) {
      metrics.push(metric("area", "面积", target.area, "area", { precision: target.precision }));
    }
    return {
      mode: "single",
      kind: "torus",
      title: "圆环面",
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: "point",
        anchor: target.point || target.center,
        centerPoint: target.center
      },
      targets: [target]
    };
  }

  if (target.geomType === "ellipse") {
    const primary = metric("majorDiameter", "长轴直径", target.majorRadius * 2, "length", { prefix: "Ø", precision: target.precision });
    const metrics = [
      metric("majorRadius", "长半轴", target.majorRadius, "length", { prefix: "R", precision: target.precision }),
      metric("minorRadius", "短半轴", target.minorRadius, "length", { prefix: "R", precision: target.precision })
    ];
    if (Number.isFinite(target.length)) {
      metrics.push(metric("length", "弧长", target.length, "length", { precision: target.precision }));
    }
    return {
      mode: "single",
      kind: "entity",
      title: "椭圆边",
      precision: target.precision,
      primary,
      metrics,
      geometry: {
        type: "point",
        anchor: target.center,
        centerPoint: target.center
      },
      targets: [target]
    };
  }

  // 通用曲线 / 自由曲面
  const hasVal = target.kind === "edge" ? Number.isFinite(target.length) : Number.isFinite(target.area);
  const primary = target.kind === "edge" && hasVal
    ? metric("length", "弧长", target.length, "length", { precision: target.precision })
    : target.kind === "face" && hasVal
      ? metric("area", "面积", target.area, "area", { precision: target.precision })
      : metric("point", "坐标", projectVectorToFrame(target.point, alignmentBasis), "point", { precision: target.precision });
  return {
    mode: "single",
    kind: "entity",
    title: target.label,
    precision: target.precision,
    primary,
    metrics: [primary],
    geometry: {
      type: "point",
      anchor: target.point
    },
    targets: [target]
  };
}

// ---------- 双实体智能组合测量 ----------

const TYPE_RANK = {
  point: 1,
  line: 2,
  circle: 3,
  cylinder: 4,
  sphere: 5,
  plane: 6,
  cone: 7,
  torus: 8,
  ellipse: 9,
  curve: 10,
  surface: 11
};

function combinePrecision(a, b) {
  return a === MEASUREMENT_PRECISION.EXACT && b === MEASUREMENT_PRECISION.EXACT
    ? MEASUREMENT_PRECISION.EXACT
    : MEASUREMENT_PRECISION.APPROXIMATE;
}

function isCircularAxisGeom(t) {
  return t.geomType === "circle" || t.geomType === "cylinder";
}

export function getDefaultMeasurementDistanceMode(rawA, rawB) {
  const a = normalizeMeasurementTarget(rawA);
  const b = normalizeMeasurementTarget(rawB);
  if (a && b && isCircularAxisGeom(a) && isCircularAxisGeom(b)) {
    return MEASUREMENT_DISTANCE_MODE.CENTER;
  }
  return MEASUREMENT_DISTANCE_MODE.MIN;
}

function solvePairOrdered(a, b, { alignmentBasis = null, distanceMode } = {}) {
  const pairPrecision = combinePrecision(a.precision, b.precision);
  const defaultMode = isCircularAxisGeom(a) && isCircularAxisGeom(b)
    ? MEASUREMENT_DISTANCE_MODE.CENTER
    : MEASUREMENT_DISTANCE_MODE.MIN;
  const mode = normalizeDistanceMode(distanceMode ?? defaultMode);

  // 1. Point - Point
  if (a.geomType === "point" && b.geomType === "point") {
    const dist = vecDist(a.point, b.point);
    const primary = metric("distance", "距离", dist, "length", { precision: pairPrecision });
    return {
      kind: "distance",
      title: "点到点",
      precision: pairPrecision,
      primary,
      metrics: [primary, ...deltaMetrics(vecSub(b.point, a.point), alignmentBasis, pairPrecision)],
      geometry: {
        type: "distance",
        anchorA: a.point,
        anchorB: b.point,
        anchor: vecScale(vecAdd(a.point, b.point), 0.5)
      }
    };
  }

  // 2. Point - Line
  if (a.geomType === "point" && b.geomType === "line") {
    const lineProj = projectPointToLine(a.point, b.origin, b.direction);
    const segProj = b.startPoint && b.endPoint
      ? projectPointToSegment(a.point, b.startPoint, b.endPoint)
      : null;
    const primary = metric("perpDistance", "垂直距离", lineProj.distance, "length", { precision: pairPrecision });
    const metrics = [primary];
    if (segProj && Math.abs(segProj.distance - lineProj.distance) > 1e-4) {
      metrics.push(metric("minDistance", "线段最小距", segProj.distance, "length", { precision: pairPrecision }));
    }
    metrics.push(...deltaMetrics(vecSub(lineProj.foot, a.point), alignmentBasis, pairPrecision));
    return {
      kind: "distance",
      title: "点到直线",
      precision: pairPrecision,
      primary,
      metrics,
      geometry: {
        type: "distance",
        anchorA: a.point,
        anchorB: lineProj.foot,
        anchor: vecScale(vecAdd(a.point, lineProj.foot), 0.5)
      }
    };
  }

  // 3. Point - Circle / Cylinder
  if (a.geomType === "point" && isCircularAxisGeom(b)) {
    const axisProj = projectPointToLine(a.point, b.origin, b.axis);
    const radialDist = axisProj.distance;
    const isCircle = b.geomType === "circle";
    const centerDist = vecDist(a.point, b.center);
    const baseRef = isCircle ? b.center : axisProj.foot;

    let nearRim;
    let farRim;
    let minVal;
    let maxVal;
    if (shouldConstrainArc(b)) {
      const ext = solvePointToArcExtrema(a.point, baseRef, b.radius, b.arc);
      nearRim = ext.min.point;
      farRim = ext.max.point;
      minVal = ext.min.distance;
      maxVal = ext.max.distance;
    } else {
      const radialVec = vecSub(a.point, axisProj.foot);
      const radialDir = vecNorm(radialVec) || anyPerpendicularUnit(b.axis);
      nearRim = vecAdd(baseRef, vecScale(radialDir, b.radius));
      farRim = vecSub(baseRef, vecScale(radialDir, b.radius));
      minVal = isCircle ? vecDist(a.point, nearRim) : Math.abs(radialDist - b.radius);
      maxVal = isCircle ? vecDist(a.point, farRim) : (radialDist + b.radius);
    }
    const centerVal = isCircle ? centerDist : radialDist;

    let anchorB = baseRef;
    let primary = metric(
      isCircle ? "centerDistance" : "axisDistance",
      isCircle ? "到圆心距" : "到轴心距",
      centerVal,
      "length",
      { precision: pairPrecision }
    );
    if (mode === MEASUREMENT_DISTANCE_MODE.MIN) {
      anchorB = nearRim;
      primary = metric("minDistance", "最小距离", minVal, "length", { precision: pairPrecision });
    } else if (mode === MEASUREMENT_DISTANCE_MODE.MAX) {
      anchorB = farRim;
      primary = metric("maxDistance", "最大距离", maxVal, "length", { precision: pairPrecision });
    }

    const metrics = [
      metric("minDistance", "最小距离", minVal, "length", { precision: pairPrecision }),
      metric(isCircle ? "centerDistance" : "axisDistance", "中心距", centerVal, "length", { precision: pairPrecision }),
      metric("maxDistance", "最大距离", maxVal, "length", { precision: pairPrecision }),
      ...deltaMetrics(vecSub(anchorB, a.point), alignmentBasis, pairPrecision)
    ];
    return {
      kind: "distance",
      title: isCircle ? "点到圆" : "点到圆柱",
      supportsDistanceMode: true,
      precision: pairPrecision,
      primary,
      metrics,
      geometry: {
        type: "distance",
        anchorA: a.point,
        anchorB,
        anchor: vecScale(vecAdd(a.point, anchorB), 0.5),
        centerPoint: b.center
      }
    };
  }

  // 4. Point - Sphere
  if (a.geomType === "point" && b.geomType === "sphere") {
    const centerDist = vecDist(a.point, b.center);
    const dirToA = vecNorm(vecSub(a.point, b.center)) || [1, 0, 0];
    const nearPt = vecAdd(b.center, vecScale(dirToA, b.radius));
    const farPt = vecSub(b.center, vecScale(dirToA, b.radius));
    const minVal = Math.abs(centerDist - b.radius);
    const maxVal = centerDist + b.radius;
    const anchorB = mode === MEASUREMENT_DISTANCE_MODE.MIN
      ? nearPt
      : mode === MEASUREMENT_DISTANCE_MODE.MAX
        ? farPt
        : b.center;
    const primary = mode === MEASUREMENT_DISTANCE_MODE.MIN
      ? metric("minDistance", "最小极限距离", minVal, "length", { precision: pairPrecision })
      : mode === MEASUREMENT_DISTANCE_MODE.MAX
        ? metric("maxDistance", "最大极限距离", maxVal, "length", { precision: pairPrecision })
        : metric("centerDistance", "到球心距", centerDist, "length", { precision: pairPrecision });
    return {
      kind: "distance",
      title: "点到球面",
      supportsDistanceMode: true,
      precision: pairPrecision,
      primary,
      metrics: [
        metric("minDistance", "最小极限距离", minVal, "length", { precision: pairPrecision }),
        metric("centerDistance", "到球心距", centerDist, "length", { precision: pairPrecision }),
        metric("maxDistance", "最大极限距离", maxVal, "length", { precision: pairPrecision }),
        ...deltaMetrics(vecSub(anchorB, a.point), alignmentBasis, pairPrecision)
      ],
      geometry: {
        type: "distance",
        anchorA: a.point,
        anchorB,
        anchor: vecScale(vecAdd(a.point, anchorB), 0.5),
        centerPoint: b.center
      }
    };
  }

  // 5. Point - Plane
  if (a.geomType === "point" && b.geomType === "plane") {
    const proj = projectPointToPlane(a.point, b.origin, b.normal);
    const primary = metric("perpDistance", "垂直距离", proj.distance, "length", { precision: pairPrecision });
    return {
      kind: "distance",
      title: "点到平面",
      precision: pairPrecision,
      primary,
      metrics: [
        primary,
        ...deltaMetrics(vecSub(proj.foot, a.point), alignmentBasis, pairPrecision)
      ],
      geometry: {
        type: "distance",
        anchorA: a.point,
        anchorB: proj.foot,
        anchor: vecScale(vecAdd(a.point, proj.foot), 0.5)
      }
    };
  }

  // 6. Line - Line
  if (a.geomType === "line" && b.geomType === "line") {
    const cosAngle = Math.abs(vecDot(a.direction, b.direction));
    const parallel = cosAngle >= PARALLEL_COS_THRESHOLD;
    const segClose = a.startPoint && a.endPoint && b.startPoint && b.endPoint
      ? closestPointsBetweenSegments(a.startPoint, a.endPoint, b.startPoint, b.endPoint)
      : null;

    if (parallel) {
      const refA = a.midPoint || a.origin;
      const proj = projectPointToLine(refA, b.origin, b.direction);
      const primary = metric("perpDistance", "平行间距", proj.distance, "length", { precision: pairPrecision });
      const metrics = [primary];
      if (segClose && Math.abs(segClose.distance - proj.distance) > 1e-4) {
        metrics.push(metric("minDistance", "线段最小距", segClose.distance, "length", { precision: pairPrecision }));
      }
      metrics.push(...deltaMetrics(vecSub(proj.foot, refA), alignmentBasis, pairPrecision));
      return {
        kind: "distance",
        title: "平行线间距",
        precision: pairPrecision,
        primary,
        metrics,
        geometry: {
          type: "distance",
          anchorA: refA,
          anchorB: proj.foot,
          anchor: vecScale(vecAdd(refA, proj.foot), 0.5)
        }
      };
    }

    const lineClose = closestPointsBetweenLines(a.origin, a.direction, b.origin, b.direction);
    const acute = angleDegBetweenAxes(a.direction, b.direction);
    const primary = metric("angle", "夹角", acute, "angle", { precision: pairPrecision });
    const metrics = [
      primary,
      metric("supplementAngle", "补角", 180 - acute, "angle", { precision: pairPrecision }),
      metric("skewDistance", "直线最小距", lineClose.distance, "length", { precision: pairPrecision })
    ];
    if (segClose && Math.abs(segClose.distance - lineClose.distance) > 1e-4) {
      metrics.push(metric("segMinDistance", "线段最小距", segClose.distance, "length", { precision: pairPrecision }));
    }
    const anchorA = segClose ? segClose.pointA : lineClose.pointA;
    const anchorB = segClose ? segClose.pointB : lineClose.pointB;
    return {
      kind: "angle",
      title: "线线夹角",
      precision: pairPrecision,
      primary,
      metrics,
      geometry: {
        type: "angle",
        anchorA,
        anchorB,
        anchor: vecScale(vecAdd(anchorA, anchorB), 0.5)
      }
    };
  }

  // 7. Line - Circle / Cylinder
  if (a.geomType === "line" && isCircularAxisGeom(b)) {
    const cosAngle = Math.abs(vecDot(a.direction, b.axis));
    const parallel = cosAngle >= PARALLEL_COS_THRESHOLD;
    const perpendicular = cosAngle <= PERPENDICULAR_COS_THRESHOLD;
    if (parallel) {
      const isCircle = b.geomType === "circle";
      const refA = isCircle
        ? projectPointToLine(b.center, a.origin, a.direction).foot
        : (a.midPoint || a.origin);
      const proj = isCircle
        ? { foot: b.center, distance: vecDist(refA, b.center) }
        : projectPointToLine(refA, b.origin, b.axis);
      const d = proj.distance;
      let minPt;
      let maxPt;
      let minVal;
      let maxVal;
      if (shouldConstrainArc(b)) {
        const ext = solvePointToArcExtrema(refA, proj.foot, b.radius, b.arc);
        minPt = ext.min.point;
        maxPt = ext.max.point;
        minVal = ext.min.distance;
        maxVal = ext.max.distance;
      } else {
        const radialDir = vecNorm(vecSub(refA, proj.foot)) || anyPerpendicularUnit(b.axis);
        minPt = vecAdd(proj.foot, vecScale(radialDir, b.radius));
        maxPt = vecSub(proj.foot, vecScale(radialDir, b.radius));
        minVal = Math.abs(d - b.radius);
        maxVal = d + b.radius;
      }
      const anchorB = mode === MEASUREMENT_DISTANCE_MODE.MIN
        ? minPt
        : mode === MEASUREMENT_DISTANCE_MODE.MAX
          ? maxPt
          : proj.foot;
      const primary = mode === MEASUREMENT_DISTANCE_MODE.MIN
        ? metric("minDistance", "最小极限距离", minVal, "length", { precision: pairPrecision })
        : mode === MEASUREMENT_DISTANCE_MODE.MAX
          ? metric("maxDistance", "最大极限距离", maxVal, "length", { precision: pairPrecision })
          : metric("axisDistance", "线轴中心距", d, "length", { precision: pairPrecision });
      return {
        kind: "distance",
        title: isCircle ? "直线到圆" : "直线到圆柱",
        supportsDistanceMode: true,
        precision: pairPrecision,
        primary,
        metrics: [
          metric("minDistance", "最小极限距离", minVal, "length", { precision: pairPrecision }),
          metric("axisDistance", "线轴中心距", d, "length", { precision: pairPrecision }),
          metric("maxDistance", "最大极限距离", maxVal, "length", { precision: pairPrecision }),
          ...deltaMetrics(vecSub(anchorB, refA), alignmentBasis, pairPrecision)
        ],
        geometry: {
          type: "distance",
          anchorA: refA,
          anchorB,
          anchor: vecScale(vecAdd(refA, anchorB), 0.5),
          centerPoint: b.center
        }
      };
    }

    // 直线垂直于孔/圆柱轴线（高频 CNC 场景：顶面直边到竖直孔的孔边距）
    if (perpendicular) {
      const planeNormal = vecNorm(vecCross(a.direction, b.axis));
      if (planeNormal) {
        const isCircle = b.geomType === "circle";
        const baseRef = isCircle
          ? b.center
          : projectPointToLine(a.midPoint || a.origin, b.origin, b.axis).foot;
        const projCenter = projectPointToPlane(baseRef, a.origin, planeNormal);
        const centerInPlane = projCenter.distance;
        const axialGap = isCircle
          ? Math.abs(vecDot(vecSub(a.origin, b.center), b.axis))
          : 0;
        let minInPlane;
        let maxInPlane;
        let minPtB;
        let maxPtB;
        if (shouldConstrainArc(b)) {
          const ext = solveArcToPlaneExtrema(baseRef, b.radius, b.arc, a.origin, planeNormal);
          minInPlane = ext.min.distance;
          maxInPlane = ext.max.distance;
          minPtB = ext.min.point;
          maxPtB = ext.max.point;
        } else {
          const toLineDir = vecNorm(vecSub(projCenter.foot, baseRef)) || planeNormal;
          if (centerInPlane >= b.radius) {
            minInPlane = centerInPlane - b.radius;
            minPtB = vecAdd(baseRef, vecScale(toLineDir, b.radius));
          } else {
            minInPlane = 0;
            const chordHalf = Math.sqrt(Math.max(0, (b.radius * b.radius) - (centerInPlane * centerInPlane)));
            minPtB = vecAdd(projCenter.foot, vecScale(a.direction, chordHalf));
          }
          maxInPlane = centerInPlane + b.radius;
          maxPtB = vecSub(baseRef, vecScale(toLineDir, b.radius));
        }
        const minVal = isCircle ? Math.hypot(minInPlane, axialGap) : minInPlane;
        const centerVal = isCircle ? Math.hypot(centerInPlane, axialGap) : centerInPlane;
        const maxVal = isCircle ? Math.hypot(maxInPlane, axialGap) : maxInPlane;
        const chosenB = mode === MEASUREMENT_DISTANCE_MODE.MIN
          ? minPtB
          : mode === MEASUREMENT_DISTANCE_MODE.MAX
            ? maxPtB
            : baseRef;
        const anchorA = projectPointToLine(chosenB, a.origin, a.direction).foot;
        const primary = mode === MEASUREMENT_DISTANCE_MODE.MIN
          ? metric("minDistance", "最小距离", minVal, "length", { precision: pairPrecision })
          : mode === MEASUREMENT_DISTANCE_MODE.MAX
            ? metric("maxDistance", "最大距离", maxVal, "length", { precision: pairPrecision })
            : metric("axisDistance", "中心距", centerVal, "length", { precision: pairPrecision });
        const metrics = [
          metric("minDistance", "最小距离", minVal, "length", { precision: pairPrecision }),
          metric("axisDistance", "中心距", centerVal, "length", { precision: pairPrecision }),
          metric("maxDistance", "最大距离", maxVal, "length", { precision: pairPrecision })
        ];
        if (isCircle && axialGap > 1e-4) {
          metrics.push(
            metric("radialDistance", "平面投影中心距", centerInPlane, "length", { precision: pairPrecision }),
            metric("axialOffset", "轴向偏移", axialGap, "length", { precision: pairPrecision })
          );
        }
        metrics.push(
          metric("angle", "线轴夹角", 90, "angle", { precision: pairPrecision }),
          ...deltaMetrics(vecSub(chosenB, anchorA), alignmentBasis, pairPrecision)
        );
        return {
          kind: "distance",
          title: isCircle ? "直线到圆" : "直线到圆柱",
          supportsDistanceMode: true,
          precision: pairPrecision,
          primary,
          metrics,
          geometry: {
            type: "distance",
            anchorA,
            anchorB: chosenB,
            anchor: vecScale(vecAdd(anchorA, chosenB), 0.5),
            centerPoint: b.center
          }
        };
      }
    }

    const close = closestPointsBetweenLines(a.origin, a.direction, b.origin, b.axis);
    const acute = angleDegBetweenAxes(a.direction, b.axis);
    const primary = metric("angle", "线轴夹角", acute, "angle", { precision: pairPrecision });
    return {
      kind: "angle",
      title: "直线与轴线",
      precision: pairPrecision,
      primary,
      metrics: [
        primary,
        metric("supplementAngle", "补角", 180 - acute, "angle", { precision: pairPrecision }),
        metric("skewDistance", "线轴最小距", close.distance, "length", { precision: pairPrecision })
      ],
      geometry: {
        type: "angle",
        anchorA: close.pointA,
        anchorB: close.pointB,
        anchor: vecScale(vecAdd(close.pointA, close.pointB), 0.5)
      }
    };
  }

  // 8. Line - Plane
  if (a.geomType === "line" && b.geomType === "plane") {
    const sinAngle = clamp(Math.abs(vecDot(a.direction, b.normal)), 0, 1);
    if (sinAngle <= PERPENDICULAR_COS_THRESHOLD) {
      const refA = a.midPoint || a.origin;
      const proj = projectPointToPlane(refA, b.origin, b.normal);
      const primary = metric("perpDistance", "垂直距离", proj.distance, "length", { precision: pairPrecision });
      return {
        kind: "distance",
        title: "直线到平面",
        precision: pairPrecision,
        primary,
        metrics: [
          primary,
          ...deltaMetrics(vecSub(proj.foot, refA), alignmentBasis, pairPrecision)
        ],
        geometry: {
          type: "distance",
          anchorA: refA,
          anchorB: proj.foot,
          anchor: vecScale(vecAdd(refA, proj.foot), 0.5)
        }
      };
    }
    const linePlaneAngle = (Math.asin(sinAngle) * 180) / Math.PI;
    const primary = metric("angle", "线面夹角", linePlaneAngle, "angle", { precision: pairPrecision });
    const metrics = [primary];
    if (a.startPoint && a.endPoint) {
      const d1 = projectPointToPlane(a.startPoint, b.origin, b.normal).distance;
      const d2 = projectPointToPlane(a.endPoint, b.origin, b.normal).distance;
      metrics.push(
        metric("minEndpointDist", "近端到面距", Math.min(d1, d2), "length", { precision: pairPrecision }),
        metric("maxEndpointDist", "远端到面距", Math.max(d1, d2), "length", { precision: pairPrecision })
      );
    }
    const refA = a.midPoint || a.origin;
    const proj = projectPointToPlane(refA, b.origin, b.normal);
    return {
      kind: "angle",
      title: "线面夹角",
      precision: pairPrecision,
      primary,
      metrics,
      geometry: {
        type: "angle",
        anchorA: refA,
        anchorB: proj.foot,
        anchor: vecScale(vecAdd(refA, proj.foot), 0.5)
      }
    };
  }

  // 9. Circle/Cylinder - Circle/Cylinder（CNC 加工最高频：最小极限距 / 中心距 / 最大极限距，3D 端点联动）
  if (isCircularAxisGeom(a) && isCircularAxisGeom(b)) {
    const cosAngle = Math.abs(vecDot(a.axis, b.axis));
    const parallel = cosAngle >= PARALLEL_COS_THRESHOLD;

    if (parallel) {
      const refPlanePoint = a.geomType === "circle" && b.geomType === "cylinder"
        ? a.center
        : b.geomType === "circle" && a.geomType === "cylinder"
          ? b.center
          : vecScale(vecAdd(a.center, b.center), 0.5);
      const axisPointA = projectPointToLine(refPlanePoint, a.origin, a.axis).foot;
      const axisPointB = projectPointToLine(axisPointA, b.origin, b.axis).foot;
      const axisDist = vecDist(axisPointA, axisPointB);
      const r1 = a.radius;
      const r2 = b.radius;
      const isCoaxial = axisDist < 1e-4;
      const useArcA = shouldConstrainArc(a);
      const useArcB = shouldConstrainArc(b);

      let minClearance;
      let minPtA;
      let minPtB;
      let maxSpan;
      let maxPtA;
      let maxPtB;

      if (useArcA || useArcB) {
        const arcExt = solveCircularArcPairExtrema(
          axisPointA,
          r1,
          useArcA ? a.arc : null,
          axisPointB,
          r2,
          useArcB ? b.arc : null,
          a.axis
        );
        minClearance = arcExt.min.distance;
        minPtA = arcExt.min.ptA;
        minPtB = arcExt.min.ptB;
        maxSpan = arcExt.max.distance;
        maxPtA = arcExt.max.ptA;
        maxPtB = arcExt.max.ptB;
      } else {
        const dirAB = vecNorm(vecSub(axisPointB, axisPointA)) || anyPerpendicularUnit(a.axis);
        if (axisDist >= r1 + r2) {
          minClearance = axisDist - r1 - r2;
          minPtA = vecAdd(axisPointA, vecScale(dirAB, r1));
          minPtB = vecSub(axisPointB, vecScale(dirAB, r2));
        } else if (axisDist <= Math.abs(r1 - r2)) {
          minClearance = Math.abs(r1 - r2) - axisDist;
          if (r1 >= r2) {
            minPtA = vecAdd(axisPointA, vecScale(dirAB, r1));
            minPtB = vecAdd(axisPointB, vecScale(dirAB, r2));
          } else {
            minPtA = vecSub(axisPointA, vecScale(dirAB, r1));
            minPtB = vecSub(axisPointB, vecScale(dirAB, r2));
          }
        } else {
          minClearance = 0;
          const x = ((axisDist * axisDist) + (r1 * r1) - (r2 * r2)) / (2 * axisDist);
          const h = Math.sqrt(Math.max(0, (r1 * r1) - (x * x)));
          const perp = vecNorm(vecCross(a.axis, dirAB)) || anyPerpendicularUnit(a.axis);
          const interPt = vecAdd(vecAdd(axisPointA, vecScale(dirAB, x)), vecScale(perp, h));
          minPtA = interPt;
          minPtB = interPt;
        }
        maxSpan = axisDist + r1 + r2;
        maxPtA = vecSub(axisPointA, vecScale(dirAB, r1));
        maxPtB = vecAdd(axisPointB, vecScale(dirAB, r2));
      }

      const bothCircles = a.geomType === "circle" && b.geomType === "circle";
      const bothCylinders = a.geomType === "cylinder" && b.geomType === "cylinder";
      const center3dDist = vecDist(a.center, b.center);
      const axialOffset = Math.abs(vecDot(vecSub(b.center, a.center), a.axis));

      // 同孔双半面/双半圆弧自动合并识别：
      // 同轴 + 等径 + 相接(minClearance≈0) + 跨完整直径，且两圆柱轴向重叠（或两圆同面）
      // 注意：同轴分离孤立圆弧（如轴承座四角 face27↔face29，minClearance>>0）与上下堆叠同轴孔（轴向不重叠）不会误命中。
      const sameRadius = Math.abs(r1 - r2) <= Math.max(1e-3, Math.max(r1, r2) * 1e-3);
      const bothFullOrSplitHole = !useArcA && !useArcB;
      const spansFullDiameter = Math.abs(maxSpan - (r1 + r2)) <= Math.max(1e-2, Math.max(r1, r2) * 1e-3);
      let hasAxialOverlap = false;
      let mergedDepth = null;
      let mergedAxialExact = false;
      let mergedCenter = vecScale(vecAdd(a.center, b.center), 0.5);
      let mergedAxisLine = null;

      if (bothCylinders && isCoaxial && sameRadius) {
        if (
          Number.isFinite(a.axialMin) && Number.isFinite(a.axialMax) &&
          Number.isFinite(b.axialMin) && Number.isFinite(b.axialMax)
        ) {
          const bEnd0 = vecAdd(b.origin, vecScale(b.axis, b.axialMin));
          const bEnd1 = vecAdd(b.origin, vecScale(b.axis, b.axialMax));
          const bt0 = vecDot(vecSub(bEnd0, a.origin), a.axis);
          const bt1 = vecDot(vecSub(bEnd1, a.origin), a.axis);
          const bMinOnA = Math.min(bt0, bt1);
          const bMaxOnA = Math.max(bt0, bt1);
          const overlap = Math.min(a.axialMax, bMaxOnA) - Math.max(a.axialMin, bMinOnA);
          if (overlap > 1e-4) {
            hasAxialOverlap = true;
            const mergedMin = Math.min(a.axialMin, bMinOnA);
            const mergedMax = Math.max(a.axialMax, bMaxOnA);
            mergedDepth = Math.max(0, mergedMax - mergedMin);
            mergedAxialExact = Boolean(a.axialLengthExact && b.axialLengthExact);
            mergedCenter = vecAdd(a.origin, vecScale(a.axis, (mergedMin + mergedMax) * 0.5));
            mergedAxisLine = [
              vecAdd(a.origin, vecScale(a.axis, mergedMin)),
              vecAdd(a.origin, vecScale(a.axis, mergedMax))
            ];
          }
        } else if (axialOffset <= 1e-4) {
          hasAxialOverlap = true;
          mergedDepth = Number.isFinite(a.axialLength)
            ? a.axialLength
            : (Number.isFinite(b.axialLength) ? b.axialLength : null);
          mergedAxialExact = Boolean(a.axialLengthExact && b.axialLengthExact);
        }
      }

      const isSameHolePair = isCoaxial &&
        sameRadius &&
        minClearance <= 1e-3 &&
        (bothFullOrSplitHole || spansFullDiameter) &&
        ((bothCylinders && hasAxialOverlap) || (bothCircles && axialOffset <= 1e-4));

      if (isSameHolePair) {
        const avgRadius = (r1 + r2) * 0.5;
        const diameter = avgRadius * 2;
        const radialDir = vecNorm(vecSub(maxPtB, maxPtA)) || anyPerpendicularUnit(a.axis);
        const rimA = vecSub(mergedCenter, vecScale(radialDir, avgRadius));
        const rimB = vecAdd(mergedCenter, vecScale(radialDir, avgRadius));
        const primary = metric("diameter", "孔径", diameter, "length", { prefix: "Ø", precision: pairPrecision });
        const metrics = [
          primary,
          metric("radius", "半径", avgRadius, "length", { prefix: "R", precision: pairPrecision })
        ];
        if (Number.isFinite(mergedDepth) && mergedDepth > ZERO_DISPLAY_EPS) {
          metrics.push(metric("axialLength", "孔深", mergedDepth, "length", {
            precision: mergedAxialExact ? MEASUREMENT_PRECISION.EXACT : MEASUREMENT_PRECISION.APPROXIMATE
          }));
        }
        if (bothCylinders && Number.isFinite(a.area) && Number.isFinite(b.area)) {
          metrics.push(metric("area", "整孔面积", a.area + b.area, "area", { precision: pairPrecision }));
        }
        metrics.push(metric("center", "轴心", projectVectorToFrame(mergedCenter, alignmentBasis), "point", { precision: pairPrecision }));
        return {
          kind: "diameter",
          title: "同孔孔径",
          sameHole: true,
          supportsDistanceMode: false,
          precision: pairPrecision,
          primary,
          metrics,
          geometry: {
            type: "diameter",
            anchorA: rimA,
            anchorB: rimB,
            anchor: mergedCenter,
            centerPoint: mergedCenter,
            ...(mergedAxisLine ? { axisLine: mergedAxisLine } : {})
          }
        };
      }

      const isOffsetCircles = bothCircles && axialOffset > 1e-4;
      const isCoaxialOffset = isCoaxial && axialOffset > 1e-4;
      const coaxialCenterExact = (a.geomType !== "cylinder" || a.axialLengthExact) &&
        (b.geomType !== "cylinder" || b.axialLengthExact);
      const effectivePrecision = isCoaxialOffset && !coaxialCenterExact
        ? MEASUREMENT_PRECISION.APPROXIMATE
        : pairPrecision;

      // 两平行圆不在同一平面时，将圆周极值点精确还原回各自所在平面，保证 3D 距离与落点真实贴合圆边
      let effectiveMin = minClearance;
      let effectiveCenter = axisDist;
      let effectiveMax = maxSpan;
      let effectiveMinPtA = minPtA;
      let effectiveMinPtB = minPtB;
      let effectiveCenterPtA = axisPointA;
      let effectiveCenterPtB = axisPointB;
      let effectiveMaxPtA = maxPtA;
      let effectiveMaxPtB = maxPtB;
      if (isOffsetCircles) {
        const shiftA = vecScale(a.axis, vecDot(vecSub(a.center, axisPointA), a.axis));
        const shiftB = vecScale(a.axis, vecDot(vecSub(b.center, axisPointB), a.axis));
        effectiveMin = Math.hypot(minClearance, axialOffset);
        effectiveCenter = center3dDist;
        effectiveMax = Math.hypot(maxSpan, axialOffset);
        effectiveMinPtA = vecAdd(minPtA, shiftA);
        effectiveMinPtB = vecAdd(minPtB, shiftB);
        effectiveCenterPtA = a.center;
        effectiveCenterPtB = b.center;
        effectiveMaxPtA = vecAdd(maxPtA, shiftA);
        effectiveMaxPtB = vecAdd(maxPtB, shiftB);
      }

      let drawA = effectiveCenterPtA;
      let drawB = effectiveCenterPtB;
      let primary;
      if (isCoaxialOffset) {
        drawA = a.center;
        drawB = b.center;
        primary = metric("axialOffset", "同轴间距", axialOffset, "length", { precision: effectivePrecision });
      } else if (mode === MEASUREMENT_DISTANCE_MODE.MIN) {
        drawA = effectiveMinPtA;
        drawB = effectiveMinPtB;
        primary = metric("minDistance", "最小距离", effectiveMin, "length", { precision: pairPrecision });
      } else if (mode === MEASUREMENT_DISTANCE_MODE.MAX) {
        drawA = effectiveMaxPtA;
        drawB = effectiveMaxPtB;
        primary = metric("maxDistance", "最大距离", effectiveMax, "length", { precision: pairPrecision });
      } else {
        primary = metric("centerDistance", isOffsetCircles ? "圆心距" : "中心距", effectiveCenter, "length", { precision: pairPrecision });
      }

      const metrics = [
        metric("minDistance", "最小距离", effectiveMin, "length", { precision: pairPrecision }),
        metric("centerDistance", isOffsetCircles ? "圆心距" : "中心距", effectiveCenter, "length", { precision: pairPrecision }),
        metric("maxDistance", "最大距离", effectiveMax, "length", { precision: pairPrecision })
      ];
      if (isOffsetCircles) {
        if (!isCoaxial) {
          metrics.push(metric("radialCenterDistance", "轴线投影距", axisDist, "length", { precision: pairPrecision }));
        }
        metrics.push(metric("axialOffset", "轴向偏移", axialOffset, "length", { precision: pairPrecision }));
      }
      metrics.push(
        ...deltaMetrics(vecSub(drawB, drawA), alignmentBasis, effectivePrecision),
        metric("diaA", "直径 1", r1 * 2, "length", { prefix: "Ø", precision: a.precision }),
        metric("diaB", "直径 2", r2 * 2, "length", { prefix: "Ø", precision: b.precision })
      );

      return {
        kind: "distance",
        title: isCoaxialOffset ? "同轴孔距" : "孔心距 / 圆柱距",
        supportsDistanceMode: !isCoaxialOffset,
        precision: effectivePrecision,
        primary,
        metrics,
        geometry: {
          type: "distance",
          anchorA: drawA,
          anchorB: drawB,
          anchor: vecScale(vecAdd(drawA, drawB), 0.5),
          centerPointA: a.center,
          centerPointB: b.center
        }
      };
    }

    const close = closestPointsBetweenLines(a.origin, a.axis, b.origin, b.axis);
    const acute = angleDegBetweenAxes(a.axis, b.axis);
    const primary = metric("angle", "轴线夹角", acute, "angle", { precision: pairPrecision });
    return {
      kind: "angle",
      title: "两轴线夹角",
      precision: pairPrecision,
      primary,
      metrics: [
        primary,
        metric("supplementAngle", "补角", 180 - acute, "angle", { precision: pairPrecision }),
        metric("axisMinDistance", "轴线最小距", close.distance, "length", { precision: pairPrecision }),
        metric("diaA", "直径 1", a.radius * 2, "length", { prefix: "Ø", precision: a.precision }),
        metric("diaB", "直径 2", b.radius * 2, "length", { prefix: "Ø", precision: b.precision })
      ],
      geometry: {
        type: "angle",
        anchorA: close.pointA,
        anchorB: close.pointB,
        anchor: vecScale(vecAdd(close.pointA, close.pointB), 0.5)
      }
    };
  }

  // 10. Circle/Cylinder - Plane
  if (isCircularAxisGeom(a) && b.geomType === "plane") {
    const dotAxisNormal = Math.abs(vecDot(a.axis, b.normal));

    // 轴线平行于平面（最常见：孔心到侧壁/底面的距离）
    if (dotAxisNormal <= PERPENDICULAR_COS_THRESHOLD) {
      const proj = projectPointToPlane(a.center, b.origin, b.normal);
      const d = proj.distance;
      let minVal;
      let maxVal;
      let minPtA;
      let minFoot;
      let maxPtA;
      let maxFoot;
      if (shouldConstrainArc(a)) {
        const ext = solveArcToPlaneExtrema(a.center, a.radius, a.arc, b.origin, b.normal);
        minVal = ext.min.distance;
        minPtA = ext.min.point;
        minFoot = ext.min.foot;
        maxVal = ext.max.distance;
        maxPtA = ext.max.point;
        maxFoot = ext.max.foot;
      } else {
        const toPlaneDir = vecNorm(vecSub(proj.foot, a.center)) || b.normal;
        if (d >= a.radius) {
          minVal = d - a.radius;
          minPtA = vecAdd(a.center, vecScale(toPlaneDir, a.radius));
          minFoot = proj.foot;
        } else {
          minVal = 0;
          const chordHalf = Math.sqrt(Math.max(0, (a.radius * a.radius) - (d * d)));
          const perpInPlane = vecNorm(vecCross(a.axis, toPlaneDir)) || anyPerpendicularUnit(a.axis);
          minPtA = vecAdd(proj.foot, vecScale(perpInPlane, chordHalf));
          minFoot = minPtA;
        }
        maxVal = d + a.radius;
        maxPtA = vecSub(a.center, vecScale(toPlaneDir, a.radius));
        maxFoot = proj.foot;
      }
      const drawA = mode === MEASUREMENT_DISTANCE_MODE.MIN
        ? minPtA
        : mode === MEASUREMENT_DISTANCE_MODE.MAX
          ? maxPtA
          : a.center;
      const drawB = mode === MEASUREMENT_DISTANCE_MODE.MIN
        ? minFoot
        : mode === MEASUREMENT_DISTANCE_MODE.MAX
          ? maxFoot
          : proj.foot;
      const primary = mode === MEASUREMENT_DISTANCE_MODE.MIN
        ? metric("minDistance", "最小距离", minVal, "length", { precision: pairPrecision })
        : mode === MEASUREMENT_DISTANCE_MODE.MAX
          ? metric("maxDistance", "最大距离", maxVal, "length", { precision: pairPrecision })
          : metric("axisDistance", "中心距", d, "length", { precision: pairPrecision });
      return {
        kind: "distance",
        title: a.geomType === "circle" ? "圆到平面" : "圆柱到平面",
        supportsDistanceMode: true,
        precision: pairPrecision,
        primary,
        metrics: [
          metric("minDistance", "最小距离", minVal, "length", { precision: pairPrecision }),
          metric("axisDistance", "中心距", d, "length", { precision: pairPrecision }),
          metric("maxDistance", "最大距离", maxVal, "length", { precision: pairPrecision }),
          ...deltaMetrics(vecSub(drawB, drawA), alignmentBasis, pairPrecision)
        ],
        geometry: {
          type: "distance",
          anchorA: drawA,
          anchorB: drawB,
          anchor: vecScale(vecAdd(drawA, drawB), 0.5),
          centerPoint: a.center
        }
      };
    }

    // 轴线垂直于平面（例如孔轴垂直于底面）
    if (dotAxisNormal >= PARALLEL_COS_THRESHOLD) {
      const centerProj = projectPointToPlane(a.center, b.origin, b.normal);
      if (a.geomType === "cylinder" && Number.isFinite(a.axialMin) && Number.isFinite(a.axialMax)) {
        const end1 = vecAdd(a.origin, vecScale(a.axis, a.axialMin));
        const end2 = vecAdd(a.origin, vecScale(a.axis, a.axialMax));
        const p1 = projectPointToPlane(end1, b.origin, b.normal);
        const p2 = projectPointToPlane(end2, b.origin, b.normal);
        const crossesPlane = (p1.signed * p2.signed) < 0;
        const nearEnd = p1.distance <= p2.distance ? { end: end1, proj: p1 } : { end: end2, proj: p2 };
        const farEnd = p1.distance <= p2.distance ? { end: end2, proj: p2 } : { end: end1, proj: p1 };
        const crossPoint = crossesPlane
          ? vecAdd(end1, vecScale(vecSub(end2, end1), Math.abs(p1.signed) / (Math.abs(p1.signed) + Math.abs(p2.signed))))
          : null;
        const minEntry = crossesPlane
          ? { end: crossPoint, proj: { foot: crossPoint, distance: 0 }, key: "minDistance", label: "最小极限距离" }
          : { end: nearEnd.end, proj: nearEnd.proj, key: "minDistance", label: "最小极限距离" };
        const endPrecision = a.axialLengthExact ? pairPrecision : MEASUREMENT_PRECISION.APPROXIMATE;
        const chosen = mode === MEASUREMENT_DISTANCE_MODE.MAX
          ? { end: farEnd.end, proj: farEnd.proj, key: "maxDistance", label: "最大极限距离" }
          : mode === MEASUREMENT_DISTANCE_MODE.CENTER
            ? { end: a.center, proj: centerProj, key: "centerDistance", label: "中心到面距" }
            : minEntry;
        const primary = metric(chosen.key, chosen.label, chosen.proj.distance, "length", { precision: endPrecision });
        const metrics = [
          metric("minDistance", crossesPlane ? "最小极限距离" : "近端到面距", minEntry.proj.distance, "length", { precision: endPrecision }),
          metric("centerDistance", "中心到面距", centerProj.distance, "length", { precision: endPrecision }),
          metric("maxDistance", "远端到面距", farEnd.proj.distance, "length", { precision: endPrecision })
        ];
        if (crossesPlane) {
          metrics.push(metric("nearEndDistance", "近端到面距", nearEnd.proj.distance, "length", { precision: endPrecision }));
        }
        metrics.push(
          metric("angle", "轴面夹角", 90, "angle", { precision: pairPrecision }),
          ...deltaMetrics(vecSub(chosen.proj.foot, chosen.end), alignmentBasis, endPrecision)
        );
        return {
          kind: "distance",
          title: "圆柱端面到平面",
          supportsDistanceMode: true,
          precision: endPrecision,
          primary,
          metrics,
          geometry: {
            type: "distance",
            anchorA: chosen.end,
            anchorB: chosen.proj.foot,
            anchor: vecScale(vecAdd(chosen.end, chosen.proj.foot), 0.5)
          }
        };
      }
      const primary = metric("perpDistance", "垂直距离", centerProj.distance, "length", { precision: pairPrecision });
      return {
        kind: "distance",
        title: "圆到平行平面",
        precision: pairPrecision,
        primary,
        metrics: [
          primary,
          ...deltaMetrics(vecSub(centerProj.foot, a.center), alignmentBasis, pairPrecision)
        ],
        geometry: {
          type: "distance",
          anchorA: a.center,
          anchorB: centerProj.foot,
          anchor: vecScale(vecAdd(a.center, centerProj.foot), 0.5),
          centerPoint: a.center
        }
      };
    }

    // 轴线与平面斜交
    const axisPlaneAngle = (Math.asin(clamp(dotAxisNormal, 0, 1)) * 180) / Math.PI;
    const centerProj = projectPointToPlane(a.center, b.origin, b.normal);
    const primary = metric("angle", "轴面夹角", axisPlaneAngle, "angle", { precision: pairPrecision });
    return {
      kind: "angle",
      title: "轴面夹角",
      precision: pairPrecision,
      primary,
      metrics: [
        primary,
        metric("centerDistance", "中心到面距", centerProj.distance, "length", { precision: pairPrecision })
      ],
      geometry: {
        type: "angle",
        anchorA: a.center,
        anchorB: centerProj.foot,
        anchor: vecScale(vecAdd(a.center, centerProj.foot), 0.5)
      }
    };
  }

  // 11. Sphere - Sphere
  if (a.geomType === "sphere" && b.geomType === "sphere") {
    const d = vecDist(a.center, b.center);
    const dirAB = vecNorm(vecSub(b.center, a.center)) || [1, 0, 0];
    let minDist;
    let minPtA;
    let minPtB;
    if (d >= a.radius + b.radius) {
      minDist = d - a.radius - b.radius;
      minPtA = vecAdd(a.center, vecScale(dirAB, a.radius));
      minPtB = vecSub(b.center, vecScale(dirAB, b.radius));
    } else if (d <= Math.abs(a.radius - b.radius)) {
      minDist = Math.abs(a.radius - b.radius) - d;
      if (a.radius >= b.radius) {
        minPtA = vecAdd(a.center, vecScale(dirAB, a.radius));
        minPtB = vecAdd(b.center, vecScale(dirAB, b.radius));
      } else {
        minPtA = vecSub(a.center, vecScale(dirAB, a.radius));
        minPtB = vecSub(b.center, vecScale(dirAB, b.radius));
      }
    } else {
      // 两球相交：最小距离为 0，落点取交圆上的一个真实交点
      minDist = 0;
      const x = ((d * d) + (a.radius * a.radius) - (b.radius * b.radius)) / (2 * d);
      const h = Math.sqrt(Math.max(0, (a.radius * a.radius) - (x * x)));
      const perp = anyPerpendicularUnit(dirAB);
      const interPt = vecAdd(vecAdd(a.center, vecScale(dirAB, x)), vecScale(perp, h));
      minPtA = interPt;
      minPtB = interPt;
    }
    const maxDist = d + a.radius + b.radius;
    const drawA = mode === MEASUREMENT_DISTANCE_MODE.MIN
      ? minPtA
      : mode === MEASUREMENT_DISTANCE_MODE.MAX
        ? vecSub(a.center, vecScale(dirAB, a.radius))
        : a.center;
    const drawB = mode === MEASUREMENT_DISTANCE_MODE.MIN
      ? minPtB
      : mode === MEASUREMENT_DISTANCE_MODE.MAX
        ? vecAdd(b.center, vecScale(dirAB, b.radius))
        : b.center;
    const primary = mode === MEASUREMENT_DISTANCE_MODE.MIN
      ? metric("minDistance", "最小极限距离", minDist, "length", { precision: pairPrecision })
      : mode === MEASUREMENT_DISTANCE_MODE.MAX
        ? metric("maxDistance", "最大极限距离", maxDist, "length", { precision: pairPrecision })
        : metric("centerDistance", "球心距", d, "length", { precision: pairPrecision });
    return {
      kind: "distance",
      title: "球到球",
      supportsDistanceMode: true,
      precision: pairPrecision,
      primary,
      metrics: [
        metric("minDistance", "最小极限距离", minDist, "length", { precision: pairPrecision }),
        metric("centerDistance", "球心距", d, "length", { precision: pairPrecision }),
        metric("maxDistance", "最大极限距离", maxDist, "length", { precision: pairPrecision }),
        ...deltaMetrics(vecSub(drawB, drawA), alignmentBasis, pairPrecision)
      ],
      geometry: {
        type: "distance",
        anchorA: drawA,
        anchorB: drawB,
        anchor: vecScale(vecAdd(drawA, drawB), 0.5)
      }
    };
  }

  // 12. Sphere - Plane
  if (a.geomType === "sphere" && b.geomType === "plane") {
    const proj = projectPointToPlane(a.center, b.origin, b.normal);
    const toPlane = vecNorm(vecSub(proj.foot, a.center)) || b.normal;
    const minDist = Math.max(0, proj.distance - a.radius);
    const maxDist = proj.distance + a.radius;
    let minPtA;
    let minFoot;
    if (proj.distance >= a.radius) {
      minPtA = vecAdd(a.center, vecScale(toPlane, a.radius));
      minFoot = proj.foot;
    } else {
      const chordRadius = Math.sqrt(Math.max(0, (a.radius * a.radius) - (proj.distance * proj.distance)));
      const perpInPlane = anyPerpendicularUnit(b.normal);
      minPtA = vecAdd(proj.foot, vecScale(perpInPlane, chordRadius));
      minFoot = minPtA;
    }
    const drawA = mode === MEASUREMENT_DISTANCE_MODE.MIN
      ? minPtA
      : mode === MEASUREMENT_DISTANCE_MODE.MAX
        ? vecSub(a.center, vecScale(toPlane, a.radius))
        : a.center;
    const drawB = mode === MEASUREMENT_DISTANCE_MODE.MIN ? minFoot : proj.foot;
    const primary = mode === MEASUREMENT_DISTANCE_MODE.MIN
      ? metric("minDistance", "最小极限距离", minDist, "length", { precision: pairPrecision })
      : mode === MEASUREMENT_DISTANCE_MODE.MAX
        ? metric("maxDistance", "最大极限距离", maxDist, "length", { precision: pairPrecision })
        : metric("centerDistance", "球心到面距", proj.distance, "length", { precision: pairPrecision });
    return {
      kind: "distance",
      title: "球到平面",
      supportsDistanceMode: true,
      precision: pairPrecision,
      primary,
      metrics: [
        metric("minDistance", "最小极限距离", minDist, "length", { precision: pairPrecision }),
        metric("centerDistance", "球心到面距", proj.distance, "length", { precision: pairPrecision }),
        metric("maxDistance", "最大极限距离", maxDist, "length", { precision: pairPrecision }),
        ...deltaMetrics(vecSub(drawB, drawA), alignmentBasis, pairPrecision)
      ],
      geometry: {
        type: "distance",
        anchorA: drawA,
        anchorB: drawB,
        anchor: vecScale(vecAdd(drawA, drawB), 0.5)
      }
    };
  }

  // 13. Plane - Plane（台阶高度 / 板厚 / 斜面夹角）
  if (a.geomType === "plane" && b.geomType === "plane") {
    const cosAngle = Math.abs(vecDot(a.normal, b.normal));
    const parallel = cosAngle >= PARALLEL_COS_THRESHOLD;
    if (parallel) {
      const anchorA = a.center || a.point;
      const proj = projectPointToPlane(anchorA, b.origin, b.normal);
      const primary = metric("perpDistance", "垂直距离", proj.distance, "length", { precision: pairPrecision });
      const metrics = [
        primary,
        ...deltaMetrics(vecSub(proj.foot, anchorA), alignmentBasis, pairPrecision)
      ];
      // 若两平行面水平错开，附加采样最小实体距（标近似 ≈）供参考
      const sampleClose = closestPointPairFromSamples(a.samplePoints, b.samplePoints);
      if (sampleClose && sampleClose.distance > proj.distance + 0.05) {
        metrics.push(metric("minEntityDistance", "实体最小距", sampleClose.distance, "length", {
          precision: MEASUREMENT_PRECISION.APPROXIMATE
        }));
      }
      return {
        kind: "distance",
        title: "平行面间距",
        precision: pairPrecision,
        primary,
        metrics,
        geometry: {
          type: "distance",
          anchorA,
          anchorB: proj.foot,
          anchor: vecScale(vecAdd(anchorA, proj.foot), 0.5)
        }
      };
    }

    const acute = angleDegBetweenAxes(a.normal, b.normal);
    const supplement = 180 - acute;
    const intersectionLine = computePlaneIntersectionSegment(a, b);
    const sampleClose = closestPointPairFromSamples(a.samplePoints, b.samplePoints);
    const anchorA = intersectionLine ? intersectionLine[0] : (sampleClose ? sampleClose.pointA : a.center);
    const anchorB = intersectionLine ? intersectionLine[1] : (sampleClose ? sampleClose.pointB : b.center);
    const primary = metric("angle", "夹角", acute, "angle", { precision: pairPrecision });
    const metrics = [
      primary,
      metric("supplementAngle", "补角", supplement, "angle", { precision: pairPrecision })
    ];
    if (sampleClose && sampleClose.distance > 1e-3) {
      metrics.push(metric("minEntityDistance", "实体最小距", sampleClose.distance, "length", {
        precision: MEASUREMENT_PRECISION.APPROXIMATE
      }));
    }
    return {
      kind: "angle",
      title: "面面夹角",
      precision: pairPrecision,
      primary,
      metrics,
      geometry: {
        type: "angle",
        anchorA,
        anchorB,
        anchor: vecScale(vecAdd(anchorA, anchorB), 0.5),
        intersectionLine
      }
    };
  }

  // 14. 兜底：复杂曲面（B-Spline / Cone / Torus 等）或局部球面组合（标注 ≈）
  // 当一侧为简单解析几何（点/直线/平面/圆/圆柱）时，将另一侧采样点直接解析投影到该几何体，避免稀疏网格角点误差
  const samplesA = a.samplePoints?.length ? a.samplePoints : [a.point];
  const samplesB = b.samplePoints?.length ? b.samplePoints : [b.point];
  let close = null;
  if (isFallbackAnalyticProjector(a)) {
    close = closestSamplesToAnalyticTarget(samplesB, a, true);
  } else if (isFallbackAnalyticProjector(b)) {
    close = closestSamplesToAnalyticTarget(samplesA, b, false);
  } else {
    close = closestPointPairFromSamples(samplesA, samplesB);
  }
  if (!close) {
    close = {
      pointA: a.point,
      pointB: b.point,
      distance: vecDist(a.point, b.point)
    };
  }
  const approx = MEASUREMENT_PRECISION.APPROXIMATE;
  const primary = metric("minDistance", "近似最小距", close.distance, "length", { precision: approx });
  const metrics = [
    primary,
    ...deltaMetrics(vecSub(close.pointB, close.pointA), alignmentBasis, approx)
  ];
  const aHasNormalOnly = !a.axis && !a.direction && Boolean(a.normal);
  const bHasNormalOnly = !b.axis && !b.direction && Boolean(b.normal);
  const dirA = a.axis || a.direction || a.normal || null;
  const dirB = b.axis || b.direction || b.normal || null;
  if (dirA && dirB) {
    const rawAngle = angleDegBetweenAxes(dirA, dirB);
    if (aHasNormalOnly !== bHasNormalOnly) {
      const planeAngle = Math.max(0, 90 - rawAngle);
      const isLine = a.geomType === "line" || b.geomType === "line";
      metrics.push(metric("angle", isLine ? "线面夹角" : "轴面夹角", planeAngle, "angle", { precision: pairPrecision }));
    } else {
      metrics.push(metric("angle", "方向夹角", rawAngle, "angle", { precision: pairPrecision }));
    }
  }
  return {
    kind: "distance",
    title: `${a.label} 到 ${b.label}`,
    precision: approx,
    primary,
    metrics,
    geometry: {
      type: "distance",
      anchorA: close.pointA,
      anchorB: close.pointB,
      anchor: vecScale(vecAdd(close.pointA, close.pointB), 0.5)
    }
  };
}

function isFallbackAnalyticProjector(target) {
  return target.geomType === "point" ||
    target.geomType === "line" ||
    target.geomType === "plane" ||
    target.geomType === "circle" ||
    target.geomType === "cylinder";
}

function projectPointToAnalyticTarget(point, target) {
  if (target.geomType === "point") {
    return { point: target.point, distance: vecDist(point, target.point) };
  }
  if (target.geomType === "line") {
    const proj = target.startPoint && target.endPoint
      ? projectPointToSegment(point, target.startPoint, target.endPoint)
      : projectPointToLine(point, target.origin, target.direction);
    return { point: proj.foot, distance: proj.distance };
  }
  if (target.geomType === "plane") {
    const proj = projectPointToPlane(point, target.origin, target.normal);
    return { point: proj.foot, distance: proj.distance };
  }
  if (target.geomType === "circle") {
    if (shouldConstrainArc(target)) {
      const ext = solvePointToArcExtrema(point, target.center, target.radius, target.arc);
      return { point: ext.min.point, distance: ext.min.distance };
    }
    const axisProj = projectPointToLine(point, target.center, target.axis);
    const radialDir = vecNorm(vecSub(point, axisProj.foot)) || anyPerpendicularUnit(target.axis);
    const rimPt = vecAdd(target.center, vecScale(radialDir, target.radius));
    return { point: rimPt, distance: vecDist(point, rimPt) };
  }
  if (target.geomType === "cylinder") {
    const axisProj = projectPointToLine(point, target.origin, target.axis);
    let base = axisProj.foot;
    if (Number.isFinite(target.axialMin) && Number.isFinite(target.axialMax)) {
      const clampedT = clamp(axisProj.t, target.axialMin, target.axialMax);
      base = vecAdd(target.origin, vecScale(target.axis, clampedT));
    }
    if (shouldConstrainArc(target)) {
      const ext = solvePointToArcExtrema(point, base, target.radius, target.arc);
      return { point: ext.min.point, distance: ext.min.distance };
    }
    const radialDir = vecNorm(vecSub(point, axisProj.foot)) || anyPerpendicularUnit(target.axis);
    const rimPt = vecAdd(base, vecScale(radialDir, target.radius));
    return { point: rimPt, distance: vecDist(point, rimPt) };
  }
  return null;
}

function closestSamplesToAnalyticTarget(samples, analyticTarget, analyticIsA) {
  if (!samples?.length) {
    return null;
  }
  let best = null;
  for (const pt of samples) {
    const proj = projectPointToAnalyticTarget(pt, analyticTarget);
    if (!proj) {
      continue;
    }
    if (!best || proj.distance < best.distance) {
      best = {
        pointA: analyticIsA ? proj.point : pt,
        pointB: analyticIsA ? pt : proj.point,
        distance: proj.distance
      };
    }
  }
  return best;
}

export function measureTargetPair(rawA, rawB, options = {}) {
  const a = normalizeMeasurementTarget(rawA);
  const b = normalizeMeasurementTarget(rawB);
  if (!a || !b) {
    return null;
  }
  const rankA = TYPE_RANK[a.geomType] ?? 99;
  const rankB = TYPE_RANK[b.geomType] ?? 99;
  const swapped = rankA > rankB;
  const solved = swapped
    ? solvePairOrdered(b, a, options)
    : solvePairOrdered(a, b, options);
  if (!solved) {
    return null;
  }
  if (swapped) {
    if (solved.geometry) {
      const nextGeom = { ...solved.geometry };
      if (nextGeom.anchorA && nextGeom.anchorB) {
        nextGeom.anchorA = solved.geometry.anchorB;
        nextGeom.anchorB = solved.geometry.anchorA;
      }
      if (nextGeom.centerPointA && nextGeom.centerPointB) {
        nextGeom.centerPointA = solved.geometry.centerPointB;
        nextGeom.centerPointB = solved.geometry.centerPointA;
      }
      solved.geometry = nextGeom;
    }
    if (Array.isArray(solved.metrics)) {
      const idxDiaA = solved.metrics.findIndex((m) => m.key === "diaA");
      const idxDiaB = solved.metrics.findIndex((m) => m.key === "diaB");
      if (idxDiaA >= 0 && idxDiaB >= 0) {
        const origA = solved.metrics[idxDiaA];
        const origB = solved.metrics[idxDiaB];
        solved.metrics = solved.metrics.map((m, idx) => {
          if (idx === idxDiaA) {
            return { ...origB, key: "diaA", label: origA.label };
          }
          if (idx === idxDiaB) {
            return { ...origA, key: "diaB", label: origB.label };
          }
          return m;
        });
      }
    }
  }
  // 距离类测量自动附带红(X)/绿(Y)/蓝(Z) 3D 正交分量折线
  if (solved.kind === "distance" && solved.geometry?.anchorA && solved.geometry?.anchorB) {
    const componentSegments = buildComponentSegments(
      solved.geometry.anchorA,
      solved.geometry.anchorB,
      options.alignmentBasis || null
    );
    if (componentSegments.length) {
      solved.geometry = {
        ...solved.geometry,
        componentSegments
      };
    }
  }
  return {
    mode: "pair",
    ...solved,
    targets: [a, b]
  };
}

// ---------- 格式化 ----------

export function formatMeasurementNumber(value, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return "";
  }
  const clampedDecimals = clamp(Math.round(Number(decimals) || 2), 0, 6);
  const normalized = Math.abs(num) < (0.5 * Math.pow(10, -clampedDecimals)) ? 0 : num;
  return normalized.toFixed(clampedDecimals);
}

export function formatMeasurementMetric(
  item,
  { unit = MEASUREMENT_UNIT.MM, decimals = 2, includeApproxPrefix = true } = {}
) {
  if (!item) {
    return "";
  }
  const approxPrefix = includeApproxPrefix && item.precision === MEASUREMENT_PRECISION.APPROXIMATE ? "≈ " : "";
  const prefix = item.prefix ? `${item.prefix}` : "";
  const isInch = unit === MEASUREMENT_UNIT.INCH;

  if (item.valueType === "length") {
    const converted = isInch ? Number(item.value) / MM_PER_INCH : Number(item.value);
    const suffix = isInch ? " in" : " mm";
    return `${approxPrefix}${prefix}${formatMeasurementNumber(converted, decimals)}${suffix}`;
  }
  if (item.valueType === "area") {
    const converted = isInch ? Number(item.value) / (MM_PER_INCH * MM_PER_INCH) : Number(item.value);
    const suffix = isInch ? " in²" : " mm²";
    return `${approxPrefix}${formatMeasurementNumber(converted, decimals)}${suffix}`;
  }
  if (item.valueType === "angle") {
    return `${approxPrefix}${formatMeasurementNumber(item.value, decimals)}°`;
  }
  if (item.valueType === "point" && Array.isArray(item.value) && item.value.length >= 3) {
    const scale = isInch ? 1 / MM_PER_INCH : 1;
    const coords = item.value.slice(0, 3).map((v) => formatMeasurementNumber(Number(v) * scale, decimals));
    return `${approxPrefix}(${coords.join(", ")})`;
  }
  return `${approxPrefix}${String(item.value ?? "")}`;
}
