import test from "node:test";
import assert from "node:assert/strict";
import {
  MEASUREMENT_DISTANCE_MODE,
  MEASUREMENT_PRECISION,
  MEASUREMENT_SNAP_KIND,
  MEASUREMENT_UNIT,
  formatMeasurementMetric,
  getDefaultMeasurementDistanceMode,
  measureSingleTarget,
  measureTargetPair
} from "cadjs/lib/viewer/measurementMath.js";

const approxEqual = (actual, expected, tol = 1e-6) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `expected ${actual} to be within ${tol} of ${expected}`
  );
};

test("单实体测量：整圆与圆弧给出精确直径/半径/弧长/包角", () => {
  const fullCircle = measureSingleTarget({
    kind: "edge",
    curveType: "circle",
    closed: true,
    length: 2 * Math.PI * 6,
    params: {
      center: [10, 20, 0],
      axis: [0, 0, 1],
      radius: 6,
      arcAngleDeg: 360,
      isFullCircle: true
    }
  });
  assert.equal(fullCircle.precision, MEASUREMENT_PRECISION.EXACT);
  assert.equal(fullCircle.primary.prefix, "Ø");
  approxEqual(fullCircle.primary.value, 12);
  assert.equal(formatMeasurementMetric(fullCircle.primary, { unit: MEASUREMENT_UNIT.MM, decimals: 2 }), "Ø12.00 mm");

  const arc = measureSingleTarget({
    kind: "edge",
    curveType: "circle",
    closed: false,
    length: Math.PI * 5,
    params: {
      center: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 10,
      arcAngleDeg: 90,
      isFullCircle: false,
      midPoint: [7.071068, 7.071068, 0]
    }
  });
  assert.equal(arc.primary.prefix, "R");
  approxEqual(arc.primary.value, 10);
  const arcAngle = arc.metrics.find((m) => m.key === "arcAngle");
  approxEqual(arcAngle.value, 90);
});

test("单实体测量：圆柱面给出直径、半径与轴向孔深", () => {
  const cyl = measureSingleTarget({
    kind: "face",
    surfaceType: "cylinder",
    area: 2 * Math.PI * 5 * 20,
    params: {
      origin: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 5,
      axialMin: 0,
      axialMax: 20
    }
  });
  approxEqual(cyl.primary.value, 10);
  const depth = cyl.metrics.find((m) => m.key === "axialLength");
  assert.equal(depth.precision, MEASUREMENT_PRECISION.EXACT);
  approxEqual(depth.value, 20);
  assert.equal(cyl.geometry.axisLine.length, 2);
});

test("双实体测量：两平行圆柱孔给出精确中心距、最小壁厚、最大总跨度，且 distanceMode 联动 3D 端点", () => {
  const holeA = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 5, axialMin: 0, axialMax: 20 }
  };
  const holeB = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [30, 40, 10], axis: [0, 0, 1], radius: 8, axialMin: 0, axialMax: 20 }
  };
  const centerRes = measureTargetPair(holeA, holeB, { distanceMode: MEASUREMENT_DISTANCE_MODE.CENTER });
  assert.equal(centerRes.precision, MEASUREMENT_PRECISION.EXACT);
  approxEqual(centerRes.primary.value, 50); // 3-4-5 三角形
  approxEqual(centerRes.metrics.find((m) => m.key === "minDistance").value, 37); // 50 - 5 - 8
  approxEqual(centerRes.metrics.find((m) => m.key === "maxDistance").value, 63); // 50 + 5 + 8
  assert.equal(centerRes.geometry.componentSegments.length, 2); // dx + dy

  const minRes = measureTargetPair(holeA, holeB, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, 37);
  approxEqual(
    Math.hypot(
      minRes.geometry.anchorB[0] - minRes.geometry.anchorA[0],
      minRes.geometry.anchorB[1] - minRes.geometry.anchorA[1],
      minRes.geometry.anchorB[2] - minRes.geometry.anchorA[2]
    ),
    37
  );

  const maxRes = measureTargetPair(holeA, holeB, { distanceMode: MEASUREMENT_DISTANCE_MODE.MAX });
  approxEqual(maxRes.primary.value, 63);
  approxEqual(
    Math.hypot(
      maxRes.geometry.anchorB[0] - maxRes.geometry.anchorA[0],
      maxRes.geometry.anchorB[1] - maxRes.geometry.anchorA[1],
      maxRes.geometry.anchorB[2] - maxRes.geometry.anchorA[2]
    ),
    63
  );
});

test("双实体测量：同心内含圆柱最小壁厚正确", () => {
  const outer = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 20, axialMin: 0, axialMax: 10 }
  };
  const inner = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [2, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 0, axialMax: 10 }
  };
  const res = measureTargetPair(outer, inner, { distanceMode: MEASUREMENT_DISTANCE_MODE.CENTER });
  approxEqual(res.primary.value, 2);
  approxEqual(res.metrics.find((m) => m.key === "minDistance").value, 8); // |20 - 10| - 2
  approxEqual(res.metrics.find((m) => m.key === "maxDistance").value, 32);
});

test("双实体测量：平行台阶面垂直距离 + 斜面夹角（含 3D 交线段）", () => {
  const planeA = {
    kind: "face",
    surfaceType: "plane",
    center: [0, 0, 10],
    normal: [0, 0, 1],
    params: { origin: [0, 0, 10], axis: [0, 0, 1] }
  };
  const planeB = {
    kind: "face",
    surfaceType: "plane",
    center: [50, 0, 25],
    normal: [0, 0, -1],
    params: { origin: [50, 0, 25], axis: [0, 0, -1] }
  };
  const parallel = measureTargetPair(planeA, planeB);
  assert.equal(parallel.precision, MEASUREMENT_PRECISION.EXACT);
  approxEqual(parallel.primary.value, 15);

  const tiltedPlane = {
    kind: "face",
    surfaceType: "plane",
    center: [0, 0, 0],
    normal: [0, Math.SQRT1_2, Math.SQRT1_2],
    params: { origin: [0, 0, 0], axis: [0, Math.SQRT1_2, Math.SQRT1_2] }
  };
  const angleRes = measureTargetPair(planeA, tiltedPlane);
  assert.equal(angleRes.kind, "angle");
  approxEqual(angleRes.primary.value, 45);
  approxEqual(angleRes.metrics.find((m) => m.key === "supplementAngle").value, 135);
  assert.equal(angleRes.geometry.intersectionLine.length, 2);
});

test("双实体测量：圆柱到平行平面给出轴心距、最小距与最大距（交换顺序结果一致）", () => {
  const cyl = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [15, 0, 0], axis: [0, 0, 1], radius: 4, axialMin: 0, axialMax: 10 }
  };
  const wall = {
    kind: "face",
    surfaceType: "plane",
    center: [0, 0, 5],
    normal: [1, 0, 0],
    params: { origin: [0, 0, 5], axis: [1, 0, 0] }
  };
  const res1 = measureTargetPair(cyl, wall, { distanceMode: MEASUREMENT_DISTANCE_MODE.CENTER });
  const res2 = measureTargetPair(wall, cyl, { distanceMode: MEASUREMENT_DISTANCE_MODE.CENTER });
  approxEqual(res1.primary.value, 15);
  approxEqual(res2.primary.value, 15);
  approxEqual(res1.metrics.find((m) => m.key === "minDistance").value, 11);
  approxEqual(res1.metrics.find((m) => m.key === "maxDistance").value, 19);

  const minRes = measureTargetPair(cyl, wall, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, 11);
  const maxRes = measureTargetPair(cyl, wall, { distanceMode: MEASUREMENT_DISTANCE_MODE.MAX });
  approxEqual(maxRes.primary.value, 19);
});

test("双实体测量：摆正坐标系下 ΔX/ΔY/ΔZ 按摆正基轴投影", () => {
  const pA = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT, point: [0, 0, 0] };
  const pB = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT, point: [10, 20, 30] };
  // 摆正系把原 X 当 Z′、原 Y 当 X′、原 Z 当 Y′
  const alignmentBasis = {
    xAxis: [0, 1, 0],
    yAxis: [0, 0, 1],
    zAxis: [1, 0, 0]
  };
  const res = measureTargetPair(pA, pB, { alignmentBasis });
  approxEqual(res.metrics.find((m) => m.key === "dx").value, 20);
  approxEqual(res.metrics.find((m) => m.key === "dy").value, 30);
  approxEqual(res.metrics.find((m) => m.key === "dz").value, 10);
});

test("自由曲面/纯网格表面点自动标记 approximate 并带 ≈ 前缀", () => {
  const pA = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.SURFACE_POINT, point: [0, 0, 0] };
  const pB = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.SURFACE_POINT, point: [25.4, 0, 0] };
  const res = measureTargetPair(pA, pB);
  assert.equal(res.precision, MEASUREMENT_PRECISION.APPROXIMATE);
  assert.equal(formatMeasurementMetric(res.primary, { unit: MEASUREMENT_UNIT.INCH, decimals: 3 }), "≈ 1.000 in");
});

test("双实体测量：平行直线位于圆柱内部时，最小距离等于 |d - r| 且与 3D 标注线段一致", () => {
  const line = {
    kind: "edge",
    curveType: "line",
    params: {
      origin: [2, 0, 0],
      direction: [0, 0, 1],
      startPoint: [2, 0, 0],
      endPoint: [2, 0, 20],
      midPoint: [2, 0, 10]
    }
  };
  const cyl = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 0, axialMax: 20 }
  };
  const minRes = measureTargetPair(line, cyl, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, 8);
  approxEqual(
    Math.hypot(
      minRes.geometry.anchorB[0] - minRes.geometry.anchorA[0],
      minRes.geometry.anchorB[1] - minRes.geometry.anchorA[1],
      minRes.geometry.anchorB[2] - minRes.geometry.anchorA[2]
    ),
    8
  );
  approxEqual(minRes.metrics.find((m) => m.key === "axisDistance").value, 2);
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, 12);
});

test("圆柱轴向范围退化估算（axialExact=false）与同轴估算中心自动标为 approximate", () => {
  const approxCyl = measureSingleTarget({
    kind: "face",
    surfaceType: "cylinder",
    params: {
      origin: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 5,
      axialMin: 0,
      axialMax: 20,
      axialExact: false
    }
  });
  const depth = approxCyl.metrics.find((m) => m.key === "axialLength");
  assert.equal(depth.precision, MEASUREMENT_PRECISION.APPROXIMATE);

  const cylA = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 5, axialMin: 0, axialMax: 10, axialExact: false }
  };
  const cylB = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 10, axialMax: 20, axialExact: true }
  };
  const coaxial = measureTargetPair(cylA, cylB);
  assert.equal(coaxial.precision, MEASUREMENT_PRECISION.APPROXIMATE);
  assert.equal(coaxial.primary.precision, MEASUREMENT_PRECISION.APPROXIMATE);
  approxEqual(coaxial.primary.value, 10);
  approxEqual(coaxial.metrics.find((m) => m.key === "minDistance").value, 5);
});

test("双实体测量：同轴相邻部分圆柱弧（如底部轴承座 face27 ↔ face29）给出真实最小/最大距离与弧上端点", () => {
  const face27 = {
    kind: "face",
    surfaceType: "cylinder",
    area: 698.172303,
    center: [51.722105, -51.722105, 14],
    params: { origin: [0, 0, 31], axis: [0, 0, -1], radius: 73.5, axialMin: 3, axialMax: 31 }
  };
  const face29 = {
    kind: "face",
    surfaceType: "cylinder",
    area: 698.172303,
    center: [51.722105, 51.722105, 14],
    params: { origin: [0, 0, 31], axis: [0, 0, -1], radius: 73.5, axialMin: 3, axialMax: 31 }
  };
  const expectedMin = 2 * Math.sqrt((73.5 * 73.5) - (60 * 60)); // 84.90583...
  const minRes = measureTargetPair(face27, face29, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, expectedMin, 1e-2);
  approxEqual(minRes.metrics.find((m) => m.key === "centerDistance").value, 0, 1e-6);
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, 120, 1e-2);
  // 3D 端点应落在实体 120x120 范围内，不悬空越界
  assert.ok(Math.abs(minRes.geometry.anchorA[0] - 60) < 0.05);
  assert.ok(Math.abs(minRes.geometry.anchorB[0] - 60) < 0.05);

  const maxRes = measureTargetPair(face27, face29, { distanceMode: MEASUREMENT_DISTANCE_MODE.MAX });
  approxEqual(maxRes.primary.value, 120, 1e-2);
  approxEqual(maxRes.metrics.find((m) => m.key === "dy").value, 120, 1e-2);
  assert.ok(Math.abs(maxRes.geometry.anchorA[1]) <= 60.05);
  assert.ok(Math.abs(maxRes.geometry.anchorB[1]) <= 60.05);

  // 对角圆弧（face27 ↔ face28/face26）：存在对径点，最大距离为 147mm 且端点落在对角弧上
  const faceOpposite = {
    kind: "face",
    surfaceType: "cylinder",
    area: 698.172303,
    center: [-51.722105, 51.722105, 14],
    params: { origin: [0, 0, 31], axis: [0, 0, -1], radius: 73.5, axialMin: 3, axialMax: 31 }
  };
  const diagMax = measureTargetPair(face27, faceOpposite, { distanceMode: MEASUREMENT_DISTANCE_MODE.MAX });
  approxEqual(diagMax.primary.value, 147, 1e-2);
  assert.ok(Math.abs(diagMax.geometry.anchorA[0]) <= 60.05 && Math.abs(diagMax.geometry.anchorA[1]) <= 60.05);
  const diagMin = measureTargetPair(face27, faceOpposite, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  assert.ok(diagMin.primary.value > 140);
});

test("双实体测量：带后端 isSplitFullHole 标记的 180° 拆分半孔（面或孔口圆边）保持整孔最小壁厚与最大跨度语义且面/边一致", () => {
  // 两个孔中心距 89mm、半径 5.5mm，即使各自被拆为 180° 半圆柱或 180° 半圆弧且朝向相反
  const holeHalfFaceA = {
    kind: "face",
    surfaceType: "cylinder",
    area: Math.PI * 5.5 * 28,
    center: [44.5, 48, 14],
    params: {
      origin: [44.5, 44.5, 28],
      axis: [0, 0, -1],
      radius: 5.5,
      axialMin: 0,
      axialMax: 28,
      startPoint: [39.0, 44.5, 14],
      midPoint: [44.5, 50.0, 14],
      endPoint: [50.0, 44.5, 14],
      arcAngleDeg: 180,
      isFullCircle: false,
      isSplitFullHole: true
    }
  };
  const holeHalfFaceB = {
    kind: "face",
    surfaceType: "cylinder",
    area: Math.PI * 5.5 * 28,
    center: [44.5, -48, 14],
    params: {
      origin: [44.5, -44.5, 28],
      axis: [0, 0, -1],
      radius: 5.5,
      axialMin: 0,
      axialMax: 28,
      startPoint: [50.0, -44.5, 14],
      midPoint: [44.5, -50.0, 14],
      endPoint: [39.0, -44.5, 14],
      arcAngleDeg: 180,
      isFullCircle: false,
      isSplitFullHole: true
    }
  };
  const holeHalfEdgeB = {
    kind: "edge",
    curveType: "circle",
    closed: false,
    params: {
      center: [44.5, -44.5, 28],
      axis: [0, 0, -1],
      radius: 5.5,
      startPoint: [50.0, -44.5, 28],
      midPoint: [44.5, -50.0, 28],
      endPoint: [39.0, -44.5, 28],
      arcAngleDeg: 180,
      isFullCircle: false,
      isSplitFullHole: true
    }
  };

  const faceFace = measureTargetPair(holeHalfFaceA, holeHalfFaceB, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  const faceEdge = measureTargetPair(holeHalfFaceA, holeHalfEdgeB, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(faceFace.primary.value, 78, 1e-4);
  approxEqual(faceEdge.primary.value, 78, 1e-4);
  approxEqual(faceFace.metrics.find((m) => m.key === "centerDistance").value, 89, 1e-4);
  approxEqual(faceEdge.metrics.find((m) => m.key === "centerDistance").value, 89, 1e-4);
  approxEqual(faceFace.metrics.find((m) => m.key === "maxDistance").value, 100, 1e-4);
  approxEqual(faceEdge.metrics.find((m) => m.key === "maxDistance").value, 100, 1e-4);

  // 单选拆分孔口半圆边也按整圆显示直径 Ø11.00 mm
  const singleRim = measureSingleTarget(holeHalfEdgeB);
  assert.equal(singleRim.kind, "diameter");
  assert.equal(singleRim.primary.prefix, "Ø");
  approxEqual(singleRim.primary.value, 11, 1e-4);
});

test("双实体测量：真实 180° 腰型孔两端（isSplitFullHole=false）严格按物理弧域截断，不悬空落入空腔", () => {
  // 左端 180° 半圆朝 -X，右端 180° 半圆朝 +X，中心距 30mm，半径 5mm
  const slotLeft = {
    kind: "face",
    surfaceType: "cylinder",
    params: {
      origin: [-15, 0, 0],
      axis: [0, 0, 1],
      radius: 5,
      axialMin: 0,
      axialMax: 10,
      startPoint: [-15, 5, 5],
      midPoint: [-20, 0, 5],
      endPoint: [-15, -5, 5],
      arcAngleDeg: 180,
      isFullCircle: false,
      isSplitFullHole: false
    }
  };
  const slotRight = {
    kind: "face",
    surfaceType: "cylinder",
    params: {
      origin: [15, 0, 0],
      axis: [0, 0, 1],
      radius: 5,
      axialMin: 0,
      axialMax: 10,
      startPoint: [15, -5, 5],
      midPoint: [20, 0, 5],
      endPoint: [15, 5, 5],
      arcAngleDeg: 180,
      isFullCircle: false,
      isSplitFullHole: false
    }
  };
  const minRes = measureTargetPair(slotLeft, slotRight, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, 30, 1e-4); // 真实最小距为两直边交界处 30mm，而非空腔内的 20mm
  approxEqual(minRes.metrics.find((m) => m.key === "centerDistance").value, 30, 1e-4);
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, 40, 1e-4); // 槽总长 40mm
});

test("双实体测量：局部圆柱弧到对面侧壁平面（face27 ↔ X=-60）不误报 0.00 mm", () => {
  const face27 = {
    kind: "face",
    surfaceType: "cylinder",
    area: 698.172303,
    center: [51.722105, -51.722105, 14],
    params: { origin: [0, 0, 31], axis: [0, 0, -1], radius: 73.5, axialMin: 3, axialMax: 31 }
  };
  const leftWall = {
    kind: "face",
    surfaceType: "plane",
    center: [-60, 0, 14],
    normal: [-1, 0, 0],
    params: { origin: [-60, 0, 14], axis: [-1, 0, 0] }
  };
  const minRes = measureTargetPair(face27, leftWall, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, 60 + Math.sqrt((73.5 * 73.5) - (60 * 60)), 1e-2); // ~102.45 mm
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, 120, 1e-2);
  approxEqual(minRes.metrics.find((m) => m.key === "axisDistance").value, 60, 1e-4);
});

test("双实体测量：圆柱垂直穿过平面时最小极限距离为 0", () => {
  const cyl = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 0, axialMax: 50, axialExact: true }
  };
  const midPlane = {
    kind: "face",
    surfaceType: "plane",
    center: [0, 0, 20],
    normal: [0, 0, 1],
    params: { origin: [0, 0, 20], axis: [0, 0, 1] }
  };
  const minRes = measureTargetPair(cyl, midPlane, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, 0);
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, 30);
});

test("双实体测量：直线垂直于圆柱轴线（顶面直边到竖直孔）直接给出孔边距与距离模式", () => {
  const edge = {
    kind: "edge",
    curveType: "line",
    params: { origin: [0, 60, 28], direction: [1, 0, 0], startPoint: [-60, 60, 28], endPoint: [60, 60, 28], midPoint: [0, 60, 28] }
  };
  const hole = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 40, 0], axis: [0, 0, 1], radius: 5, axialMin: 0, axialMax: 28 }
  };
  const minRes = measureTargetPair(edge, hole, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  assert.equal(minRes.kind, "distance");
  assert.equal(minRes.supportsDistanceMode, true);
  approxEqual(minRes.primary.value, 15);
  approxEqual(minRes.metrics.find((m) => m.key === "axisDistance").value, 20);
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, 25);
});

test("双实体测量：点到局部圆弧边给出真实弧上最近/最远端点", () => {
  const pt = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT, point: [-20, 0, 0] };
  // 位于第一象限的 90° 圆弧，半径 10，起点 (10,0,0) 终点 (0,10,0)
  const arc = {
    kind: "edge",
    curveType: "circle",
    closed: false,
    params: {
      center: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 10,
      arcAngleDeg: 90,
      isFullCircle: false,
      startPoint: [10, 0, 0],
      midPoint: [Math.SQRT1_2 * 10, Math.SQRT1_2 * 10, 0],
      endPoint: [0, 10, 0]
    }
  };
  const minRes = measureTargetPair(pt, arc, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  // 最近点应为弧端点 (0, 10, 0)，距离 sqrt(20^2 + 10^2) = 22.3607，而非虚拟圆上的 (-10, 0, 0) 距离 10
  approxEqual(minRes.primary.value, Math.hypot(20, 10), 1e-4);
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, 30, 1e-4);
});

test("双实体测量：内含球与相交球的最小距离 3D 端点与主读数严格一致", () => {
  const outer = { kind: "face", surfaceType: "sphere", params: { center: [0, 0, 0], radius: 20 } };
  const inner = { kind: "face", surfaceType: "sphere", params: { center: [2, 0, 0], radius: 10 } };
  const nested = measureTargetPair(outer, inner, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(nested.primary.value, 8);
  approxEqual(
    Math.hypot(
      nested.geometry.anchorB[0] - nested.geometry.anchorA[0],
      nested.geometry.anchorB[1] - nested.geometry.anchorA[1],
      nested.geometry.anchorB[2] - nested.geometry.anchorA[2]
    ),
    8
  );

  const s1 = { kind: "face", surfaceType: "sphere", params: { center: [0, 0, 0], radius: 10 } };
  const s2 = { kind: "face", surfaceType: "sphere", params: { center: [12, 0, 0], radius: 10 } };
  const inter = measureTargetPair(s1, s2, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(inter.primary.value, 0);
  approxEqual(
    Math.hypot(
      inter.geometry.anchorB[0] - inter.geometry.anchorA[0],
      inter.geometry.anchorB[1] - inter.geometry.anchorA[1],
      inter.geometry.anchorB[2] - inter.geometry.anchorA[2]
    ),
    0
  );
});

test("单实体测量：局部圆柱弧面使用半径标尺且端点落在真实弧面上", () => {
  const face27 = measureSingleTarget({
    kind: "face",
    surfaceType: "cylinder",
    area: 698.172303,
    center: [51.722105, -51.722105, 14],
    params: { origin: [0, 0, 31], axis: [0, 0, -1], radius: 73.5, axialMin: 3, axialMax: 31 }
  });
  assert.equal(face27.kind, "radius");
  assert.equal(face27.primary.prefix, "R");
  approxEqual(face27.primary.value, 73.5);
  assert.ok(face27.geometry.anchorB[0] > 40 && face27.geometry.anchorB[1] < -40);
});

test("兜底分支：直线/平面/圆柱与复杂曲面组合使用解析投影避免稀疏采样误差，且轴面夹角语义一致", () => {
  // 120×120 平面仅含 4 个角点采样，上方 5mm 处竖直圆锥（axis 垂直于平面 = 90°）
  const bigPlane = {
    kind: "face",
    surfaceType: "plane",
    center: [0, 0, 0],
    normal: [0, 0, 1],
    params: { origin: [0, 0, 0], axis: [0, 0, 1] },
    samplePoints: [[-60, -60, 0], [60, -60, 0], [60, 60, 0], [-60, 60, 0]]
  };
  const cone = {
    kind: "face",
    surfaceType: "cone",
    center: [0, 0, 10],
    params: { origin: [0, 0, 5], axis: [0, 0, 1], semiAngleRad: Math.PI / 6 },
    samplePoints: [[0, 0, 5], [2, 0, 10], [-2, 0, 10]]
  };
  const planeCone = measureTargetPair(bigPlane, cone);
  approxEqual(planeCone.primary.value, 5, 1e-4);
  approxEqual(planeCone.geometry.anchorA[0], 0, 1e-4);
  approxEqual(planeCone.geometry.anchorA[2], 0, 1e-4);
  const coneAngle = planeCone.metrics.find((m) => m.key === "angle");
  assert.equal(coneAngle.label, "轴面夹角");
  approxEqual(coneAngle.value, 90, 1e-4);

  // 100mm 长直边仅含 2 个端点，中点上方 5mm 处球面采样点
  const longLine = {
    kind: "edge",
    curveType: "line",
    params: {
      origin: [0, 0, 0],
      direction: [1, 0, 0],
      startPoint: [0, 0, 0],
      endPoint: [100, 0, 0],
      midPoint: [50, 0, 0]
    },
    samplePoints: [[0, 0, 0], [100, 0, 0]]
  };
  const spherePatch = {
    kind: "face",
    surfaceType: "sphere",
    center: [50, 15, 0],
    params: { center: [50, 15, 0], radius: 10 },
    samplePoints: [[50, 5, 0], [55, 6.34, 0]]
  };
  const lineSphere = measureTargetPair(longLine, spherePatch);
  approxEqual(lineSphere.primary.value, 5, 1e-4);
  approxEqual(lineSphere.geometry.anchorA[0], 50, 1e-4);
  approxEqual(lineSphere.geometry.anchorA[1], 0, 1e-4);

  // 圆柱（仅上下端采样）到圆环面中段采样点
  const cyl = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 0, axialMax: 50 },
    samplePoints: [[10, 0, 0], [10, 0, 50]]
  };
  const torus = {
    kind: "face",
    surfaceType: "torus",
    center: [25, 0, 25],
    params: { center: [25, 0, 25], axis: [0, 0, 1], majorRadius: 10, minorRadius: 2 },
    samplePoints: [[15, 0, 25], [35, 0, 25]]
  };
  const cylTorus = measureTargetPair(cyl, torus);
  approxEqual(cylTorus.primary.value, 5, 1e-4);
  approxEqual(cylTorus.geometry.anchorA[0], 10, 1e-4);
  approxEqual(cylTorus.geometry.anchorA[2], 25, 1e-4);
});

test("双实体测量：非共面直线垂直于圆边时计算真实 3D 距离且 3D 标注点严格落在直线上", () => {
  const bottomEdge = {
    kind: "edge",
    curveType: "line",
    params: {
      origin: [0, 30, 0],
      direction: [1, 0, 0],
      startPoint: [-50, 30, 0],
      endPoint: [50, 30, 0],
      midPoint: [0, 30, 0]
    }
  };
  const topCircle = {
    kind: "edge",
    curveType: "circle",
    closed: true,
    params: { center: [0, 0, 50], axis: [0, 0, 1], radius: 10, isFullCircle: true, arcAngleDeg: 360 }
  };
  const minRes = measureTargetPair(bottomEdge, topCircle, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(minRes.primary.value, Math.hypot(20, 50), 1e-4);
  approxEqual(minRes.metrics.find((m) => m.key === "axisDistance").value, Math.hypot(30, 50), 1e-4);
  approxEqual(minRes.metrics.find((m) => m.key === "maxDistance").value, Math.hypot(40, 50), 1e-4);
  approxEqual(minRes.metrics.find((m) => m.key === "radialDistance").value, 30, 1e-4);
  approxEqual(minRes.metrics.find((m) => m.key === "axialOffset").value, 50, 1e-4);
  approxEqual(minRes.metrics.find((m) => m.key === "dz").value, 50, 1e-4);
  // anchorA 必须严格落在 Z=0 的直线上，不悬空
  approxEqual(minRes.geometry.anchorA[1], 30, 1e-6);
  approxEqual(minRes.geometry.anchorA[2], 0, 1e-6);
  approxEqual(
    Math.hypot(
      minRes.geometry.anchorB[0] - minRes.geometry.anchorA[0],
      minRes.geometry.anchorB[1] - minRes.geometry.anchorA[1],
      minRes.geometry.anchorB[2] - minRes.geometry.anchorA[2]
    ),
    minRes.primary.value,
    1e-4
  );

  // 直线穿过圆内部（Y=6, Z=50, R=10）：最小距为 0 且落点在圆周上（非空腔内部）
  const crossingEdge = {
    kind: "edge",
    curveType: "line",
    params: { origin: [0, 6, 50], direction: [1, 0, 0], startPoint: [-20, 6, 50], endPoint: [20, 6, 50] }
  };
  const crossRes = measureTargetPair(crossingEdge, topCircle, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(crossRes.primary.value, 0, 1e-6);
  approxEqual(Math.hypot(crossRes.geometry.anchorB[0], crossRes.geometry.anchorB[1]), 10, 1e-4);
});

test("双实体测量：圆+圆柱落点贴合圆平面、错位平行/同轴双圆使用真实 3D 距离、相交圆柱落点在壁面且交换顺序同步直径 1/2", () => {
  // 1. 圆 + 圆柱（交换传入顺序：先圆柱后圆）
  const cyl = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 8, axialMin: 0, axialMax: 50 }
  };
  const rimCircle = {
    kind: "edge",
    curveType: "circle",
    closed: true,
    params: { center: [40, 0, 50], axis: [0, 0, 1], radius: 5, isFullCircle: true, arcAngleDeg: 360 }
  };
  const cylThenCircle = measureTargetPair(cyl, rimCircle, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(cylThenCircle.primary.value, 27, 1e-4);
  // 圆侧落点应贴合 Z=50（不悬空在中间 Z=37.5）
  approxEqual(cylThenCircle.geometry.anchorB[2], 50, 1e-4);
  approxEqual(cylThenCircle.geometry.anchorA[2], 50, 1e-4);
  // 直径 1 对应先选的圆柱（Ø16），直径 2 对应后选的圆（Ø10）
  approxEqual(cylThenCircle.metrics.find((m) => m.key === "diaA").value, 16, 1e-4);
  approxEqual(cylThenCircle.metrics.find((m) => m.key === "diaB").value, 10, 1e-4);

  // 2. 同轴错位双圆（通孔上下孔口圆 Z=0 与 Z=50, R=10）
  const topRim = {
    kind: "edge",
    curveType: "circle",
    closed: true,
    params: { center: [0, 0, 50], axis: [0, 0, 1], radius: 10, isFullCircle: true, arcAngleDeg: 360 }
  };
  const botRim = {
    kind: "edge",
    curveType: "circle",
    closed: true,
    params: { center: [0, 0, 0], axis: [0, 0, 1], radius: 10, isFullCircle: true, arcAngleDeg: 360 }
  };
  const coaxCircles = measureTargetPair(topRim, botRim);
  approxEqual(coaxCircles.primary.value, 50, 1e-4);
  approxEqual(coaxCircles.metrics.find((m) => m.key === "minDistance").value, 50, 1e-4);
  approxEqual(coaxCircles.metrics.find((m) => m.key === "maxDistance").value, Math.hypot(20, 50), 1e-4);

  // 3. 平行错位双圆（(0,0,50) 与 (40,0,0), R=10）
  const farBotRim = {
    kind: "edge",
    curveType: "circle",
    closed: true,
    params: { center: [40, 0, 0], axis: [0, 0, 1], radius: 10, isFullCircle: true, arcAngleDeg: 360 }
  };
  const offsetMin = measureTargetPair(topRim, farBotRim, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(offsetMin.primary.value, Math.hypot(20, 50), 1e-4);
  approxEqual(offsetMin.metrics.find((m) => m.key === "centerDistance").value, Math.hypot(40, 50), 1e-4);
  approxEqual(offsetMin.metrics.find((m) => m.key === "radialCenterDistance").value, 40, 1e-4);
  approxEqual(offsetMin.geometry.anchorA[2], 50, 1e-4);
  approxEqual(offsetMin.geometry.anchorB[2], 0, 1e-4);

  // 4. 相交全圆柱落点在两圆柱真实交线上（不在圆心中点）
  const c1 = { kind: "face", surfaceType: "cylinder", params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 0, axialMax: 20 } };
  const c2 = { kind: "face", surfaceType: "cylinder", params: { origin: [12, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 0, axialMax: 20 } };
  const interCyl = measureTargetPair(c1, c2, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(interCyl.primary.value, 0, 1e-6);
  approxEqual(Math.hypot(interCyl.geometry.anchorA[0], interCyl.geometry.anchorA[1]), 10, 1e-4);
  approxEqual(Math.hypot(interCyl.geometry.anchorA[0] - 12, interCyl.geometry.anchorA[1]), 10, 1e-4);

  // 5. 三段拆分同轴阶梯孔（isSplitFullHole=true）即使非重叠 120° 段也按整孔算壁厚
  const stepOuter = {
    kind: "face",
    surfaceType: "cylinder",
    params: {
      origin: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 10,
      axialMin: 0,
      axialMax: 10,
      startPoint: [10, 0, 5],
      midPoint: [5, 8.660254, 5],
      endPoint: [-5, 8.660254, 5],
      arcAngleDeg: 120,
      isFullCircle: false,
      isSplitFullHole: true
    }
  };
  const stepInner = {
    kind: "face",
    surfaceType: "cylinder",
    params: {
      origin: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 6,
      axialMin: 0,
      axialMax: 10,
      startPoint: [-6, 0, 5],
      midPoint: [-3, -5.196152, 5],
      endPoint: [3, -5.196152, 5],
      arcAngleDeg: 120,
      isFullCircle: false,
      isSplitFullHole: true
    }
  };
  const stepRes = measureTargetPair(stepOuter, stepInner, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(stepRes.primary.value, 4, 1e-4);
  approxEqual(stepRes.metrics.find((m) => m.key === "maxDistance").value, 16, 1e-4);
});

test("精确 350° 缺口圆弧不被误判为整圆，相交柱/球与平面落点在表面，单球半径指向命中面", () => {
  // 350° 开口环（-175°..+175°，缺口在 -X 方向），测 (-20, 0, 0) 到缺口环最小距
  const rad175 = (175 * Math.PI) / 180;
  const openRing = {
    kind: "edge",
    curveType: "circle",
    closed: false,
    params: {
      center: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 10,
      startPoint: [10 * Math.cos(-rad175), 10 * Math.sin(-rad175), 0],
      midPoint: [10, 0, 0],
      endPoint: [10 * Math.cos(rad175), 10 * Math.sin(rad175), 0],
      arcAngleDeg: 350,
      isFullCircle: false,
      isSplitFullHole: false
    }
  };
  const pt = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT, point: [-20, 0, 0] };
  const ringRes = measureTargetPair(pt, openRing, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  const expectedRingMin = Math.hypot(-20 - (10 * Math.cos(rad175)), 10 * Math.sin(rad175));
  approxEqual(ringRes.primary.value, expectedRingMin, 1e-4);
  assert.ok(ringRes.primary.value > 10.01, "350° 开口环不应落到缺口虚拟圆点上");

  // 平面切过圆柱与球面（X=6, R=10）：最小距为 0 且落点位于表面交线（距轴/球心 = 10）
  const cutPlane = {
    kind: "face",
    surfaceType: "plane",
    center: [6, 0, 5],
    normal: [1, 0, 0],
    params: { origin: [6, 0, 5], axis: [1, 0, 0] }
  };
  const cyl = { kind: "face", surfaceType: "cylinder", params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, axialMin: 0, axialMax: 10 } };
  const cylCut = measureTargetPair(cyl, cutPlane, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(cylCut.primary.value, 0, 1e-6);
  approxEqual(cylCut.geometry.anchorA[0], 6, 1e-4);
  approxEqual(Math.hypot(cylCut.geometry.anchorA[0], cylCut.geometry.anchorA[1]), 10, 1e-4);

  const sph = { kind: "face", surfaceType: "sphere", params: { center: [0, 0, 5], radius: 10 } };
  const sphCut = measureTargetPair(sph, cutPlane, { distanceMode: MEASUREMENT_DISTANCE_MODE.MIN });
  approxEqual(sphCut.primary.value, 0, 1e-6);
  approxEqual(sphCut.geometry.anchorA[0], 6, 1e-4);
  approxEqual(
    Math.hypot(sphCut.geometry.anchorA[0], sphCut.geometry.anchorA[1], sphCut.geometry.anchorA[2] - 5),
    10,
    1e-4
  );

  // 单球面点击 (-5, -5, -5) 处 1/8 圆角，半径线应朝 (-,-,-) 象限而非固定 +X
  const cornerSphere = measureSingleTarget({
    kind: "face",
    surfaceType: "sphere",
    point: [-5, -5, -5],
    params: { center: [0, 0, 0], radius: 10 }
  });
  assert.ok(
    cornerSphere.geometry.anchorB[0] < 0 &&
    cornerSphere.geometry.anchorB[1] < 0 &&
    cornerSphere.geometry.anchorB[2] < 0
  );
  approxEqual(
    Math.hypot(
      cornerSphere.geometry.anchorB[0],
      cornerSphere.geometry.anchorB[1],
      cornerSphere.geometry.anchorB[2]
    ),
    10,
    1e-4
  );
});

test("测孔策略：同孔双半面（含斜面微小高差）与同孔双半圆自动合并输出孔径与孔深", () => {
  // 1. 常规通孔被拆分为左右两片 180° 半圆柱面（即使未传 isSplitFullHole）
  const leftHalf = {
    kind: "face",
    surfaceType: "cylinder",
    area: Math.PI * 6 * 28,
    params: {
      origin: [24.5, -8, 0],
      axis: [0, 0, 1],
      radius: 6,
      axialMin: 0,
      axialMax: 28,
      startPoint: [24.5, -2, 14],
      midPoint: [18.5, -8, 14],
      endPoint: [24.5, -14, 14],
      arcAngleDeg: 180,
      isFullCircle: false
    }
  };
  const rightHalf = {
    kind: "face",
    surfaceType: "cylinder",
    area: Math.PI * 6 * 28,
    params: {
      origin: [24.5, -8, 0],
      axis: [0, 0, 1],
      radius: 6,
      axialMin: 0,
      axialMax: 28,
      startPoint: [24.5, -14, 14],
      midPoint: [30.5, -8, 14],
      endPoint: [24.5, -2, 14],
      arcAngleDeg: 180,
      isFullCircle: false
    }
  };
  const sameFlat = measureTargetPair(leftHalf, rightHalf);
  assert.equal(sameFlat.kind, "diameter");
  assert.equal(sameFlat.sameHole, true);
  assert.equal(sameFlat.supportsDistanceMode, false);
  assert.equal(sameFlat.primary.prefix, "Ø");
  approxEqual(sameFlat.primary.value, 12, 1e-4);
  approxEqual(sameFlat.metrics.find((m) => m.key === "axialLength").value, 28, 1e-4);
  approxEqual(
    Math.hypot(
      sameFlat.geometry.anchorB[0] - sameFlat.geometry.anchorA[0],
      sameFlat.geometry.anchorB[1] - sameFlat.geometry.anchorA[1],
      sameFlat.geometry.anchorB[2] - sameFlat.geometry.anchorA[2]
    ),
    12,
    1e-4
  );

  // 2. 斜面孔：两半圆柱轴向区间略有高度差 [0, 28] 与 [1.2, 29.2]，仍应识别为同孔孔径与合并孔深
  const slopedRight = {
    ...rightHalf,
    params: { ...rightHalf.params, axialMin: 1.2, axialMax: 29.2 }
  };
  const sameSloped = measureTargetPair(leftHalf, slopedRight);
  assert.equal(sameSloped.kind, "diameter");
  assert.equal(sameSloped.sameHole, true);
  approxEqual(sameSloped.primary.value, 12, 1e-4);
  approxEqual(sameSloped.metrics.find((m) => m.key === "axialLength").value, 29.2, 1e-4);

  // 3. 同孔孔口两段同面 180° 半圆边也合并输出孔径
  const rimA = {
    kind: "edge",
    curveType: "circle",
    closed: false,
    params: {
      center: [0, 0, 20],
      axis: [0, 0, 1],
      radius: 6,
      startPoint: [0, 6, 20],
      midPoint: [-6, 0, 20],
      endPoint: [0, -6, 20],
      arcAngleDeg: 180,
      isFullCircle: false
    }
  };
  const rimB = {
    kind: "edge",
    curveType: "circle",
    closed: false,
    params: {
      center: [0, 0, 20],
      axis: [0, 0, 1],
      radius: 6,
      startPoint: [0, -6, 20],
      midPoint: [6, 0, 20],
      endPoint: [0, 6, 20],
      arcAngleDeg: 180,
      isFullCircle: false
    }
  };
  const sameRim = measureTargetPair(rimA, rimB);
  assert.equal(sameRim.kind, "diameter");
  assert.equal(sameRim.sameHole, true);
  approxEqual(sameRim.primary.value, 12, 1e-4);
});

test("测孔策略：两不同孔默认走中心距（孔心距），孔到平面保持默认最小边距", () => {
  const holeA = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 6, axialMin: 0, axialMax: 20 }
  };
  const holeB = {
    kind: "face",
    surfaceType: "cylinder",
    params: { origin: [30, 0, 0], axis: [0, 0, 1], radius: 6, axialMin: 0, axialMax: 20 }
  };
  const wall = {
    kind: "face",
    surfaceType: "plane",
    center: [22, 0, 10],
    normal: [1, 0, 0],
    params: { origin: [22, 0, 10], axis: [1, 0, 0] }
  };

  assert.equal(getDefaultMeasurementDistanceMode(holeA, holeB), MEASUREMENT_DISTANCE_MODE.CENTER);
  assert.equal(getDefaultMeasurementDistanceMode(holeA, wall), MEASUREMENT_DISTANCE_MODE.MIN);

  // 未显式传 distanceMode 时，双孔默认返回中心距 30，孔到平面默认返回最小边距 16
  const defaultHoles = measureTargetPair(holeA, holeB);
  assert.equal(defaultHoles.primary.key, "centerDistance");
  approxEqual(defaultHoles.primary.value, 30, 1e-4);

  const defaultHoleWall = measureTargetPair(holeA, wall);
  assert.equal(defaultHoleWall.primary.key, "minDistance");
  approxEqual(defaultHoleWall.primary.value, 16, 1e-4);
});
