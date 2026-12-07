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
  showComponentLines = true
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
    // 把标签稍微沿垂直于线段的法向推开 14px，避免压在线上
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
  width,
  height,
  measurements = [],
  activeMeasurementId = "",
  pendingTarget = null,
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

  const items = [];
  for (const record of Array.isArray(measurements) ? measurements : []) {
    const projected = projectRecord({
      record,
      active: Boolean(activeMeasurementId && record.id === activeMeasurementId),
      isPreview: false,
      project,
      unit,
      decimals,
      showComponentLines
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
      showComponentLines
    })
    : null;

  const pendingPoint = pendingTarget?.point ? project(pendingTarget.point) : null;
  const pendingMarker = pendingPoint
    ? {
      x: pendingPoint.x,
      y: pendingPoint.y,
      snapKind: pendingTarget.snapKind || pendingTarget.kind || "point",
      badgeText: SNAP_KIND_LABELS[pendingTarget.snapKind] || "已选点 1"
    }
    : null;

  const hoverPoint = hoverSnap?.point ? project(hoverSnap.point) : null;
  const hoverMarker = hoverPoint
    ? {
      x: hoverPoint.x,
      y: hoverPoint.y,
      snapKind: hoverSnap.snapKind || hoverSnap.kind || "point",
      badgeText: SNAP_KIND_LABELS[hoverSnap.snapKind] || ""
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
    !approxPointEqual(left.hoverMarker, right.hoverMarker) ||
    left.hoverMarker?.snapKind !== right.hoverMarker?.snapKind ||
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
