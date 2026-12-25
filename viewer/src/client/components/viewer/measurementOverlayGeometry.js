// 测量 3D 标注的屏幕空间投影计算（纯几何，不碰 React/DOM，可直接单测）。
//
// 严格沿用 boundingBoxGeometry.js 的坐标链路：
//   CAD 局部点 [x, y, z] -> modelGroup.localToWorld(vec) -> vec.project(camera) -> 屏幕 CSS 像素 (x, y)
// 这样视角旋转、零件摆正四元数、模型偏移与缩放全都自动保持一致。

import {
  formatMeasurementMetric,
  formatMeasurementNumber,
  MM_PER_INCH,
  toVec3
} from "cadjs/lib/viewer/measurementMath.js";
import { SNAP_KIND_LABELS } from "./measurementSnap.js";

const EQUAL_EPSILON_PX = 0.5;
const LEADER_PILL_HALF_W = 42;
const LEADER_PILL_HALF_H = 15;
const LEADER_SHELF_GAP_PX = 14;
const LEADER_CLEAR_MARGIN_PX = 24;
const LEADER_MIN_DIST_PX = 46;

function rectsOverlap(a, b) {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

function rayExitBoxDist(mx, my, ux, uy, box) {
  let tExit = Infinity;
  if (Math.abs(ux) > 1e-6) {
    const tx = ux > 0 ? (box.maxX - mx) / ux : (box.minX - mx) / ux;
    if (tx > 0) {
      tExit = Math.min(tExit, tx);
    }
  }
  if (Math.abs(uy) > 1e-6) {
    const ty = uy > 0 ? (box.maxY - my) / uy : (box.minY - my) / uy;
    if (ty > 0) {
      tExit = Math.min(tExit, ty);
    }
  }
  return Number.isFinite(tExit) ? tExit : 0;
}

function projectBoundsToScreenBox(bounds, project) {
  const min = toVec3(bounds?.min);
  const max = toVec3(bounds?.max);
  if (!min || !max) {
    return null;
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const ix of [0, 1]) {
    for (const iy of [0, 1]) {
      for (const iz of [0, 1]) {
        const pt = project([
          ix ? max[0] : min[0],
          iy ? max[1] : min[1],
          iz ? max[2] : min[2]
        ]);
        if (!pt) {
          continue;
        }
        minX = Math.min(minX, pt.x);
        maxX = Math.max(maxX, pt.x);
        minY = Math.min(minY, pt.y);
        maxY = Math.max(maxY, pt.y);
        count += 1;
      }
    }
  }
  if (!count || !Number.isFinite(minX) || !Number.isFinite(maxX)) {
    return null;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5
  };
}

/**
 * 工程图折线引出路径：中点 anchor -> 折点 knee -> 水平托肩接入数值牌中心。
 * 拖动数值牌跨过中点时自动左右翻转水平段。
 */
export function computeElbowLeaderPath(anchor, label, { pillHalfW = LEADER_PILL_HALF_W, shelfGap = LEADER_SHELF_GAP_PX } = {}) {
  if (!anchor || !label) {
    return null;
  }
  const mx = Number(anchor.x);
  const my = Number(anchor.y);
  const lx = Number(label.x);
  const ly = Number(label.y);
  if (!Number.isFinite(mx) || !Number.isFinite(my) || !Number.isFinite(lx) || !Number.isFinite(ly)) {
    return null;
  }
  const onRight = lx >= mx;
  const edgeX = onRight ? (lx - pillHalfW) : (lx + pillHalfW);
  const kneeX = onRight
    ? Math.max(mx + 8, edgeX - shelfGap)
    : Math.min(mx - 8, edgeX + shelfGap);
  return {
    ax: mx,
    ay: my,
    kx: kneeX,
    ky: ly,
    bx: lx,
    by: ly
  };
}

/**
 * 计算自动避让零件投影包围盒与右侧浮动面板/ViewCube 的最佳折线引出终点。
 */
function computeAutoLeaderLabel({
  a,
  b,
  partScreenBox,
  width,
  height,
  avoidRightPanel = true
}) {
  const mx = (a.x + b.x) * 0.5;
  const my = (a.y + b.y) * 0.5;
  const abLen = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const n1x = -(b.y - a.y) / abLen;
  const n1y = (b.x - a.x) / abLen;

  const refCx = partScreenBox ? partScreenBox.cx : width * 0.5;
  const refCy = partScreenBox ? partScreenBox.cy : height * 0.5;
  const outLen = Math.hypot(mx - refCx, my - refCy);
  const outX = outLen > 4 ? (mx - refCx) / outLen : 0;
  const outY = outLen > 4 ? (my - refCy) / outLen : -1;

  const candidates = [
    { x: n1x, y: n1y, bias: 0 },
    { x: -n1x, y: -n1y, bias: 0 },
    { x: outX, y: outY, bias: 6 },
    { x: 0, y: -1, bias: 10 },
    { x: 0, y: 1, bias: 14 },
    { x: -1, y: 0, bias: 14 },
    { x: -0.707, y: -0.707, bias: 10 },
    { x: 0.707, y: -0.707, bias: 10 },
    { x: -0.707, y: 0.707, bias: 15 },
    { x: 0.707, y: 0.707, bias: 15 }
  ];

  const expandedPart = partScreenBox
    ? {
      minX: partScreenBox.minX - LEADER_CLEAR_MARGIN_PX - (LEADER_PILL_HALF_W * 0.5),
      maxX: partScreenBox.maxX + LEADER_CLEAR_MARGIN_PX + (LEADER_PILL_HALF_W * 0.5),
      minY: partScreenBox.minY - LEADER_CLEAR_MARGIN_PX - LEADER_PILL_HALF_H,
      maxY: partScreenBox.maxY + LEADER_CLEAR_MARGIN_PX + LEADER_PILL_HALF_H
    }
    : null;

  const obstacles = [];
  if (avoidRightPanel && width >= 460) {
    // 右上角 ViewCube 与右侧 244px 测量浮卡区域，避免自动引出重叠
    obstacles.push({ minX: width - 116, maxX: width, minY: 0, maxY: 188 });
    obstacles.push({ minX: width - 270, maxX: width, minY: 188, maxY: Math.min(height, 560) });
  }

  let best = null;
  for (const dir of candidates) {
    const dLen = Math.hypot(dir.x, dir.y) || 1;
    const ux = dir.x / dLen;
    const uy = dir.y / dLen;

    let dist = LEADER_MIN_DIST_PX;
    if (expandedPart) {
      const inside = mx >= expandedPart.minX && mx <= expandedPart.maxX &&
        my >= expandedPart.minY && my <= expandedPart.maxY;
      if (inside) {
        const exitDist = rayExitBoxDist(mx, my, ux, uy, expandedPart) + 8;
        // 零件放得非常大（充满屏幕）时限制单次引出上限，避免强行拉到屏幕最远角
        const maxReasonable = Math.max(LEADER_MIN_DIST_PX, Math.min(width, height) * 0.42);
        dist = Math.max(LEADER_MIN_DIST_PX, Math.min(exitDist, maxReasonable));
      }
    }

    const lx = mx + (ux * dist);
    const ly = my + (uy * dist);

    const padX = Math.min(LEADER_PILL_HALF_W + 14, width * 0.35);
    const padY = Math.min(LEADER_PILL_HALF_H + 14, height * 0.35);
    const inView = lx >= padX && lx <= width - padX && ly >= padY && ly <= height - padY;

    const pillBox = {
      minX: lx - LEADER_PILL_HALF_W,
      maxX: lx + LEADER_PILL_HALF_W,
      minY: ly - LEADER_PILL_HALF_H,
      maxY: ly + LEADER_PILL_HALF_H
    };
    const hitsObstacle = obstacles.some((obs) => rectsOverlap(pillBox, obs));
    const hitsPart = partScreenBox ? rectsOverlap(pillBox, partScreenBox) : false;

    let score = dist + dir.bias;
    if (!inView) {
      score += 1000;
    }
    if (hitsObstacle) {
      score += 600;
    }
    if (hitsPart) {
      score += 400;
    }
    if (uy < -0.2) {
      score -= 8;
    }

    if (!best || score < best.score) {
      best = { x: lx, y: ly, score };
    }
  }

  const safePadX = Math.min(LEADER_PILL_HALF_W + 12, width * 0.45);
  const safePadY = Math.min(LEADER_PILL_HALF_H + 12, height * 0.45);
  return {
    x: Math.min(Math.max(safePadX, best.x), width - safePadX),
    y: Math.min(Math.max(safePadY, best.y), height - safePadY)
  };
}

export function projectLocalPointToScreen({ THREE, camera, modelGroup, point, width, height }) {
  const vec = toVec3(point);
  if (!vec || !THREE?.Vector3 || !camera || !modelGroup?.localToWorld) {
    return null;
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const projected = new THREE.Vector3(vec[0], vec[1], vec[2]);
  modelGroup.localToWorld(projected);
  projected.project(camera);
  if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y) || !Number.isFinite(projected.z)) {
    return null;
  }
  return {
    x: (projected.x * 0.5 + 0.5) * width,
    y: (-projected.y * 0.5 + 0.5) * height,
    depth: projected.z
  };
}

function projectRecord({
  record,
  active,
  isPreview,
  project,
  unit,
  decimals,
  showComponentLines = true,
  partScreenBox = null,
  width = 0,
  height = 0,
  avoidRightPanel = true
}) {
  if (!record || record.visible === false) {
    return null;
  }
  const geom = record.geometry || {};
  const labelText = formatMeasurementMetric(record.primary, { unit, decimals });
  const a = geom.anchorA ? project(geom.anchorA) : null;
  const b = geom.anchorB ? project(geom.anchorB) : null;
  const singleAnchor = geom.anchor ? project(geom.anchor) : null;

  let line = null;
  let label = null;
  let leaderAnchor = null;
  let leader = null;
  let intersectionLine = null;
  if (Array.isArray(geom.intersectionLine) && geom.intersectionLine.length === 2) {
    const p1 = project(geom.intersectionLine[0]);
    const p2 = project(geom.intersectionLine[1]);
    if (p1 && p2) {
      intersectionLine = { ax: p1.x, ay: p1.y, bx: p2.x, by: p2.y };
      label = {
        x: (p1.x + p2.x) * 0.5,
        y: ((p1.y + p2.y) * 0.5) - 16,
        text: labelText
      };
    }
  }

  if (!intersectionLine && a && b) {
    const pixelLen = Math.hypot(b.x - a.x, b.y - a.y);
    line = { ax: a.x, ay: a.y, bx: b.x, by: b.y, lengthPx: pixelLen };
    const recordMode = record.mode || "pair";
    const recordKind = record.kind || "distance";
    const useElbowLeader = recordMode === "pair" ||
      (recordMode === "single" && (recordKind === "diameter" || recordKind === "radius"));

    if (useElbowLeader) {
      leaderAnchor = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      const autoPos = computeAutoLeaderLabel({
        a,
        b,
        partScreenBox,
        width,
        height,
        avoidRightPanel
      });
      label = {
        x: autoPos.x,
        y: autoPos.y,
        text: labelText
      };
      leader = computeElbowLeaderPath(leaderAnchor, label);
    } else {
      // 单选边长等其余线段保持轻量法向偏移 14px
      let nx = 0;
      let ny = -1;
      if (pixelLen > 1) {
        nx = -(b.y - a.y) / pixelLen;
        ny = (b.x - a.x) / pixelLen;
        if (ny > 0) {
          nx = -nx;
          ny = -ny;
        }
      }
      label = {
        x: ((a.x + b.x) * 0.5) + (nx * 14),
        y: ((a.y + b.y) * 0.5) + (ny * 14),
        text: labelText
      };
    }
  } else if (!label && singleAnchor) {
    label = {
      x: singleAnchor.x,
      y: singleAnchor.y - 18,
      text: labelText
    };
  } else if (!label) {
    return null;
  }

  let axisLine = null;
  if (Array.isArray(geom.axisLine) && geom.axisLine.length === 2) {
    const p1 = project(geom.axisLine[0]);
    const p2 = project(geom.axisLine[1]);
    if (p1 && p2) {
      axisLine = { ax: p1.x, ay: p1.y, bx: p2.x, by: p2.y };
    }
  }

  // 投影 MISUMI meviy 风格的红(X)/绿(Y)/蓝(Z) 正交分量折线
  const componentLines = [];
  if (showComponentLines && Array.isArray(geom.componentSegments) && geom.componentSegments.length) {
    const isInch = unit === "in";
    for (const seg of geom.componentSegments) {
      const fromPt = project(seg.from);
      const toPt = project(seg.to);
      if (!fromPt || !toPt) {
        continue;
      }
      const lenPx = Math.hypot(toPt.x - fromPt.x, toPt.y - fromPt.y);
      const converted = isInch ? Number(seg.value) / MM_PER_INCH : Number(seg.value);
      const text = `${seg.label} ${formatMeasurementNumber(converted, decimals)}`;
      componentLines.push({
        axis: seg.axis,
        ax: fromPt.x,
        ay: fromPt.y,
        bx: toPt.x,
        by: toPt.y,
        lengthPx: lenPx,
        labelX: (fromPt.x + toPt.x) * 0.5,
        labelY: (fromPt.y + toPt.y) * 0.5,
        text
      });
    }
  }

  const centerMarkers = [];
  for (const centerPt of [geom.centerPoint, geom.centerPointA, geom.centerPointB]) {
    const projected = centerPt ? project(centerPt) : null;
    if (projected) {
      centerMarkers.push({ x: projected.x, y: projected.y });
    }
  }

  return {
    id: String(record.id || (isPreview ? "__preview__" : "")),
    mode: record.mode || "pair",
    active: Boolean(active),
    isPreview: Boolean(isPreview),
    kind: record.kind || "distance",
    precision: record.precision || "exact",
    line,
    leaderAnchor,
    leader,
    intersectionLine,
    componentLines,
    axisLine,
    centerMarkers,
    pointMarker: !line && !intersectionLine && singleAnchor ? { x: singleAnchor.x, y: singleAnchor.y } : null,
    label
  };
}

export function buildMeasurementOverlay({
  THREE,
  camera,
  modelGroup,
  modelBounds = null,
  width,
  height,
  measurements = [],
  activeMeasurementId = "",
  pendingTarget = null,
  pendingMeasurement = null,
  hoverSnap = null,
  previewResult = null,
  unit = "mm",
  decimals = 2,
  showComponentLines = true,
  showOriginMarker = false
}) {
  if (!THREE?.Vector3 || !camera || !modelGroup?.localToWorld) {
    return null;
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const project = (point) => projectLocalPointToScreen({
    THREE,
    camera,
    modelGroup,
    point,
    width,
    height
  });
  const partScreenBox = projectBoundsToScreenBox(modelBounds, project);

  const items = [];
  for (const record of Array.isArray(measurements) ? measurements : []) {
    const projected = projectRecord({
      record,
      active: Boolean(activeMeasurementId && record.id === activeMeasurementId),
      isPreview: false,
      project,
      unit,
      decimals,
      showComponentLines,
      partScreenBox,
      width,
      height,
      avoidRightPanel: Boolean(showOriginMarker)
    });
    if (projected) {
      items.push(projected);
    }
  }

  const previewItem = previewResult
    ? projectRecord({
      record: previewResult,
      active: false,
      isPreview: true,
      project,
      unit,
      decimals,
      showComponentLines,
      partScreenBox,
      width,
      height,
      avoidRightPanel: Boolean(showOriginMarker)
    })
    : null;

  // 单选孔径/圆弧半径（尚未悬停第 2 个目标进入双选预览）时，立即在 3D 视口展示折线引出孔径标注
  if (
    !previewItem &&
    pendingMeasurement &&
    (pendingMeasurement.kind === "diameter" || pendingMeasurement.kind === "radius")
  ) {
    const pendingKey = pendingTarget?.referenceId || pendingTarget?.entityTag || "single";
    const projectedPending = projectRecord({
      record: { ...pendingMeasurement, id: `__pending__:${pendingKey}` },
      active: true,
      isPreview: false,
      project,
      unit,
      decimals,
      showComponentLines,
      partScreenBox,
      width,
      height,
      avoidRightPanel: Boolean(showOriginMarker)
    });
    if (projectedPending) {
      items.push(projectedPending);
    }
  }

const FACE_SUBTYPE_LABELS = Object.freeze({
  plane: "平面",
  cylinder: "圆柱面",
  cone: "圆锥面",
  sphere: "球面",
  torus: "圆环面"
});

const EDGE_SUBTYPE_LABELS = Object.freeze({
  line: "直线边",
  circle: "圆边",
  ellipse: "椭圆边"
});

function resolveSnapMarkerMeta(snap, fallbackText = "") {
  const snapKind = snap?.snapKind || snap?.kind || "point";
  if (snapKind === "face") {
    const surfaceType = String(snap?.surfaceType || "").trim().toLowerCase();
    const subType = FACE_SUBTYPE_LABELS[surfaceType] ? surfaceType : "plane";
    return {
      snapKind,
      subType,
      badgeText: FACE_SUBTYPE_LABELS[surfaceType] || SNAP_KIND_LABELS[snapKind] || fallbackText
    };
  }
  if (snapKind === "edge") {
    const curveType = String(snap?.curveType || "").trim().toLowerCase();
    const subType = EDGE_SUBTYPE_LABELS[curveType] ? curveType : "line";
    return {
      snapKind,
      subType,
      badgeText: EDGE_SUBTYPE_LABELS[curveType] || SNAP_KIND_LABELS[snapKind] || fallbackText
    };
  }
  return {
    snapKind,
    subType: snapKind,
    badgeText: SNAP_KIND_LABELS[snapKind] || fallbackText
  };
}

  const pendingPoint = pendingTarget?.point ? project(pendingTarget.point) : null;
  const pendingMeta = pendingPoint ? resolveSnapMarkerMeta(pendingTarget, "已选点 1") : null;
  const pendingMarker = pendingPoint
    ? {
      x: pendingPoint.x,
      y: pendingPoint.y,
      snapKind: pendingMeta.snapKind,
      subType: pendingMeta.subType,
      badgeText: pendingMeta.badgeText
    }
    : null;

  const hoverPoint = hoverSnap?.point ? project(hoverSnap.point) : null;
  const hoverMeta = hoverPoint ? resolveSnapMarkerMeta(hoverSnap, "") : null;
  const hoverMarker = hoverPoint
    ? {
      x: hoverPoint.x,
      y: hoverPoint.y,
      snapKind: hoverMeta.snapKind,
      subType: hoverMeta.subType,
      badgeText: hoverMeta.badgeText
    }
    : null;

  const originProjected = showOriginMarker ? project([0, 0, 0]) : null;
  const originMarker = originProjected
    ? { x: originProjected.x, y: originProjected.y }
    : null;

  if (!items.length && !previewItem && !pendingMarker && !hoverMarker && !originMarker) {
    return null;
  }

  return {
    width,
    height,
    items,
    previewItem,
    pendingMarker,
    hoverMarker,
    originMarker
  };
}

function approxPointEqual(a, b) {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return Math.abs(a.x - b.x) <= EQUAL_EPSILON_PX && Math.abs(a.y - b.y) <= EQUAL_EPSILON_PX;
}

function approxLineEqual(a, b) {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    Math.abs(a.ax - b.ax) <= EQUAL_EPSILON_PX &&
    Math.abs(a.ay - b.ay) <= EQUAL_EPSILON_PX &&
    Math.abs(a.bx - b.bx) <= EQUAL_EPSILON_PX &&
    Math.abs(a.by - b.by) <= EQUAL_EPSILON_PX
  );
}

function itemEqual(a, b) {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.id === b.id &&
    a.active === b.active &&
    a.isPreview === b.isPreview &&
    a.label?.text === b.label?.text &&
    approxPointEqual(a.label, b.label) &&
    approxPointEqual(a.leaderAnchor, b.leaderAnchor) &&
    approxLineEqual(a.line, b.line) &&
    approxLineEqual(a.intersectionLine, b.intersectionLine) &&
    approxLineEqual(a.axisLine, b.axisLine) &&
    approxPointEqual(a.pointMarker, b.pointMarker) &&
    (a.componentLines?.length || 0) === (b.componentLines?.length || 0) &&
    (a.componentLines || []).every(
      (seg, i) => approxLineEqual(seg, b.componentLines?.[i]) && seg.text === b.componentLines?.[i]?.text
    )
  );
}

export function measurementOverlayEqual(left, right) {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  if (
    Math.abs(left.width - right.width) > EQUAL_EPSILON_PX ||
    Math.abs(left.height - right.height) > EQUAL_EPSILON_PX ||
    left.items.length !== right.items.length
  ) {
    return false;
  }
  if (
    !itemEqual(left.previewItem, right.previewItem) ||
    !approxPointEqual(left.pendingMarker, right.pendingMarker) ||
    left.pendingMarker?.snapKind !== right.pendingMarker?.snapKind ||
    left.pendingMarker?.subType !== right.pendingMarker?.subType ||
    !approxPointEqual(left.hoverMarker, right.hoverMarker) ||
    left.hoverMarker?.snapKind !== right.hoverMarker?.snapKind ||
    left.hoverMarker?.subType !== right.hoverMarker?.subType ||
    left.hoverMarker?.badgeText !== right.hoverMarker?.badgeText ||
    !approxPointEqual(left.originMarker, right.originMarker)
  ) {
    return false;
  }
  for (let i = 0; i < left.items.length; i += 1) {
    if (!itemEqual(left.items[i], right.items[i])) {
      return false;
    }
  }
  return true;
}
