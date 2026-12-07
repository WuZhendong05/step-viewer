import test from "node:test";
import assert from "node:assert/strict";
import {
  MEASUREMENT_PRECISION,
  MEASUREMENT_SNAP_KIND
} from "cadjs/lib/viewer/measurementMath.js";
import {
  MEASUREMENT_SNAP_MODE,
  formatEntityTreeTag,
  isSameMeasurementTarget,
  resolveMeasurementSnap
} from "./measurementSnap.js";

const identityProject = (pt) => ({ x: pt[0], y: pt[1], depth: pt[2] });

test("捕捉优先级：边端点优先于边本身与平面", () => {
  const edgeRef = {
    id: "e1",
    partId: "p1",
    pickData: {
      curveType: "line",
      length: 100,
      params: {
        origin: [0, 0, 0],
        direction: [1, 0, 0],
        startPoint: [0, 0, 0],
        endPoint: [100, 0, 0],
        midPoint: [50, 0, 0]
      }
    }
  };
  const faceRef = {
    id: "f1",
    partId: "p1",
    pickData: { surfaceType: "plane", params: { origin: [0, 0, 0], axis: [0, 0, 1] } }
  };

  const snap = resolveMeasurementSnap({
    cursor: { x: 4, y: 3 }, // 距端点 (0,0) = 5px <= 10px
    projectPoint: identityProject,
    hitSurfacePoint: [4, 3, 0],
    faceReference: faceRef,
    edgeCandidate: { reference: edgeRef, screenDistance: 3, hitPoint: [4, 0, 0] },
    adjacentEdges: [edgeRef]
  });
  assert.equal(snap.kind, "point");
  assert.equal(snap.snapKind, MEASUREMENT_SNAP_KIND.ENDPOINT);
  assert.equal(snap.precision, MEASUREMENT_PRECISION.EXACT);
  assert.deepEqual(snap.point, [0, 0, 0]);
});

test("圆心捕捉：光标靠近圆心时自动磁吸到圆心点", () => {
  const circleEdge = {
    id: "e_circle",
    partId: "p1",
    pickData: {
      curveType: "circle",
      closed: true,
      params: {
        center: [50, 50, 0],
        axis: [0, 0, 1],
        radius: 20,
        isFullCircle: true
      }
    }
  };
  const snap = resolveMeasurementSnap({
    cursor: { x: 54, y: 52 },
    projectPoint: identityProject,
    adjacentEdges: [circleEdge]
  });
  assert.equal(snap.kind, "point");
  assert.equal(snap.snapKind, MEASUREMENT_SNAP_KIND.CENTER);
  assert.deepEqual(snap.point, [50, 50, 0]);
});

test("纯网格模型（无 STEP 拓扑）：优先捕捉三角面顶点，否则回退到表面点且标 approximate", () => {
  const vertexSnap = resolveMeasurementSnap({
    cursor: { x: 102, y: 101 },
    projectPoint: identityProject,
    hitSurfacePoint: [102, 101, 0],
    meshTriangleVertices: [[100, 100, 0], [140, 100, 0], [100, 140, 0]]
  });
  assert.equal(vertexSnap.snapKind, MEASUREMENT_SNAP_KIND.MESH_VERTEX);
  assert.equal(vertexSnap.precision, MEASUREMENT_PRECISION.APPROXIMATE);
  assert.deepEqual(vertexSnap.point, [100, 100, 0]);

  const surfaceSnap = resolveMeasurementSnap({
    cursor: { x: 115, y: 115 },
    projectPoint: identityProject,
    hitSurfacePoint: [115, 115, 0],
    meshTriangleVertices: [[100, 100, 0], [140, 100, 0], [100, 140, 0]]
  });
  assert.equal(surfaceSnap.snapKind, MEASUREMENT_SNAP_KIND.SURFACE_POINT);
  assert.equal(surfaceSnap.precision, MEASUREMENT_PRECISION.APPROXIMATE);
});

test("仅点模式（POINT）跳过拓扑边/面，直接返回表面点", () => {
  const faceRef = {
    id: "f1",
    partId: "p1",
    pickData: { surfaceType: "plane", params: { origin: [0, 0, 0], axis: [0, 0, 1] } }
  };
  const snap = resolveMeasurementSnap({
    cursor: { x: 25, y: 25 },
    projectPoint: identityProject,
    hitSurfacePoint: [25, 25, 0],
    faceReference: faceRef,
    snapMode: MEASUREMENT_SNAP_MODE.POINT
  });
  assert.equal(snap.kind, "point");
  assert.equal(snap.snapKind, MEASUREMENT_SNAP_KIND.SURFACE_POINT);
});

test("formatEntityTreeTag 统一将 fX / eX 格式化为 faceX / edgeX", () => {
  assert.equal(formatEntityTreeTag({ displaySelector: "f12", selectorType: "face" }), "face12");
  assert.equal(formatEntityTreeTag({ displaySelector: "1.f8", selectorType: "face" }), "face8");
  assert.equal(formatEntityTreeTag({ displaySelector: "e5", selectorType: "edge" }), "edge5");
  assert.equal(formatEntityTreeTag({ displaySelector: "1.e23", selectorType: "edge" }), "edge23");
});

test("isSameMeasurementTarget 区分同边两不同端点，仅同坐标点或同面/同边判重", () => {
  const startPt = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT, referenceId: "e1", point: [0, 0, 0] };
  const endPt = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT, referenceId: "e1", point: [100, 0, 0] };
  const sameStartPt = { kind: "point", snapKind: MEASUREMENT_SNAP_KIND.ENDPOINT, referenceId: "e1", point: [0, 0, 0] };
  assert.equal(isSameMeasurementTarget(startPt, endPt), false);
  assert.equal(isSameMeasurementTarget(startPt, sameStartPt), true);

  const faceA = { kind: "face", snapKind: MEASUREMENT_SNAP_KIND.FACE, referenceId: "f1" };
  const faceB = { kind: "face", snapKind: MEASUREMENT_SNAP_KIND.FACE, referenceId: "f2" };
  assert.equal(isSameMeasurementTarget(faceA, { ...faceA }), true);
  assert.equal(isSameMeasurementTarget(faceA, faceB), false);
});
