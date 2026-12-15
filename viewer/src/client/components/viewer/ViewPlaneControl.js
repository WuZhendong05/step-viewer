import { useCallback, useRef, useState } from "react";
import { VIEW_PLANE_ACTIVE_DOT_THRESHOLD } from "./viewportCameraKit";

// CAD-style ViewCube (top-right corner of the viewport). The cube is DYNAMIC:
// its faces/bevel-edges/corner-facets are projected from a real 3D chamfered
// cube using the live camera orientation, so rotating the model rotates the
// cube with it — the cube always shows exactly which way the camera is looking.
//
// Interaction model matches mainstream CAD viewers:
//   - face   -> orthogonal view (top / bottom / front / back / left / right)
//   - edge   -> 45° axonometric view (two axes at once)
//   - corner -> isometric view (three axes at once)
//   - drag   -> free orbit; the model rotates with the cube
// Rendered as a Nord-toned chamfered engineering die (rhombicuboctahedron).

const ORIENTATION_FALLBACK = Object.freeze({
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1]
});

const VIEW_CUBE_SIZE = "5.75rem";
const VIEW_CUBE_REST_OPACITY = 0.88;
const VIEW_CUBE_HOVER_OPACITY = 1;
const CHAMFER_RATIO = 0.72;
const VIEW_CUBE_PROJECT_SCALE = 22.5;
const VIEW_CUBE_PROJECT_CENTER = Object.freeze({ x: 50, y: 50 });

// World-space directions for the cube's orthographic face views. +Z is "up"
// (WORLD_UP); -Y faces the camera at rest, +X is to the right. These ids are
// the VIEW_PLANE_FACES ids from viewportCameraKit.
const FACE_DIRECTION_BY_ID = Object.freeze({
  z: [0, 0, 1],
  zNeg: [0, 0, -1],
  yNeg: [0, -1, 0],
  y: [0, 1, 0],
  x: [1, 0, 0],
  xNeg: [-1, 0, 0]
});

// Chinese labels for the six face directions.
const FACE_LABEL_BY_ID = Object.freeze({
  z: "上",
  zNeg: "下",
  yNeg: "前",
  y: "后",
  x: "右",
  xNeg: "左"
});

const FACE_TITLE_BY_ID = Object.freeze({
  z: "俯视图（上）",
  zNeg: "仰视图（下）",
  yNeg: "前视图",
  y: "后视图",
  x: "右视图",
  xNeg: "左视图"
});

// Local screen-right (ex) and screen-down (ey) unit axes for each face, used
// to place the 4 square face vertices and compute the 2D affine label matrix.
const FACE_LOCAL_AXES = Object.freeze({
  z: { ex: [1, 0, 0], ey: [0, -1, 0] },
  zNeg: { ex: [1, 0, 0], ey: [0, 1, 0] },
  yNeg: { ex: [1, 0, 0], ey: [0, 0, -1] },
  y: { ex: [-1, 0, 0], ey: [0, 0, -1] },
  x: { ex: [0, 1, 0], ey: [0, 0, -1] },
  xNeg: { ex: [0, -1, 0], ey: [0, 0, -1] }
});

// --- 3D chamfered cube geometry ---------------------------------------------
// Six orthogonal faces of a chamfered cube (rhombicuboctahedron).
const CUBE_FACES = [
  { faceId: "z" },
  { faceId: "zNeg" },
  { faceId: "yNeg" },
  { faceId: "y" },
  { faceId: "x" },
  { faceId: "xNeg" }
];

// Twelve edges: two adjacent face normals.
const CUBE_EDGES = [
  { id: "edge-top-front", a: "z", b: "yNeg", title: "前上轴测视图" },
  { id: "edge-top-back", a: "z", b: "y", title: "后上轴测视图" },
  { id: "edge-top-left", a: "z", b: "xNeg", title: "左上轴测视图" },
  { id: "edge-top-right", a: "z", b: "x", title: "右上轴测视图" },
  { id: "edge-bottom-front", a: "zNeg", b: "yNeg", title: "前下轴测视图" },
  { id: "edge-bottom-back", a: "zNeg", b: "y", title: "后下轴测视图" },
  { id: "edge-bottom-left", a: "zNeg", b: "xNeg", title: "左下轴测视图" },
  { id: "edge-bottom-right", a: "zNeg", b: "x", title: "右下轴测视图" },
  { id: "edge-front-left", a: "yNeg", b: "xNeg", title: "前左轴测视图" },
  { id: "edge-front-right", a: "yNeg", b: "x", title: "前右轴测视图" },
  { id: "edge-back-left", a: "y", b: "xNeg", title: "后左轴测视图" },
  { id: "edge-back-right", a: "y", b: "x", title: "后右轴测视图" }
];

// Eight corners: the vertex index + its three adjacent face normals.
const CUBE_CORNERS = [
  { vertex: 0, faces: ["zNeg", "yNeg", "xNeg"], title: "等轴测视图（前·左·下）" },
  { vertex: 1, faces: ["zNeg", "yNeg", "x"], title: "等轴测视图（前·右·下）" },
  { vertex: 2, faces: ["zNeg", "y", "x"], title: "等轴测视图（后·右·下）" },
  { vertex: 3, faces: ["zNeg", "y", "xNeg"], title: "等轴测视图（后·左·下）" },
  { vertex: 4, faces: ["z", "yNeg", "xNeg"], title: "等轴测视图（前·左·上）" },
  { vertex: 5, faces: ["z", "yNeg", "x"], title: "等轴测视图（前·右·上）" },
  { vertex: 6, faces: ["z", "y", "x"], title: "等轴测视图（后·右·上）" },
  { vertex: 7, faces: ["z", "y", "xNeg"], title: "等轴测视图（后·左·上）" }
];

// Four navigation arrows around the cube, matching mainstream CAD ViewCube
// behavior (AutoCAD / SolidWorks / Fusion 360):
//   - left/right arrows orbit 90° around the world up axis (azimuth);
//   - up/down arrows flip 90° over the camera's horizontal (right) axis.
// Clicking computes the rotated view direction at click time and navigates to
// it, so each arrow lands exactly on the adjacent orthographic/axonometric view.
const NAV_ARROWS = Object.freeze([
  { id: "nav-up", cx: 50, cy: 7, title: "向上旋转视图", chevron: "M46.5 9.5 L50 5.5 L53.5 9.5", direction: "up" },
  { id: "nav-down", cx: 50, cy: 93, title: "向下旋转视图", chevron: "M46.5 90.5 L50 94.5 L53.5 90.5", direction: "down" },
  { id: "nav-left", cx: 8, cy: 50, title: "向左旋转视图", chevron: "M9.5 46.5 L5.5 50 L9.5 53.5", direction: "left" },
  { id: "nav-right", cx: 92, cy: 50, title: "向右旋转视图", chevron: "M90.5 46.5 L94.5 50 L90.5 53.5", direction: "right" }
]);

function normalizeCssLength(value, fallback = "") {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return `${value}px`;
  }
  const text = String(value || "").trim();
  return text || fallback;
}

function normalizeAxis(axis, fallback) {
  if (!Array.isArray(axis) || axis.length !== 3) {
    return [...fallback];
  }
  const x = Number(axis[0]);
  const y = Number(axis[1]);
  const z = Number(axis[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return [...fallback];
  }
  const magnitude = Math.hypot(x, y, z);
  if (magnitude < 1e-6) {
    return [...fallback];
  }
  return [x / magnitude, y / magnitude, z / magnitude];
}

function normalizeOrientation(orientation) {
  return {
    x: normalizeAxis(orientation?.x, ORIENTATION_FALLBACK.x),
    y: normalizeAxis(orientation?.y, ORIENTATION_FALLBACK.y),
    z: normalizeAxis(orientation?.z, ORIENTATION_FALLBACK.z)
  };
}

// Project a world-space point/direction into the camera view basis. The third
// component is depth (positive = toward the viewer).
function projectDirection(orientation, direction) {
  const [dx = 0, dy = 0, dz = 0] = Array.isArray(direction) ? direction : [0, 0, 0];
  return [
    orientation.x[0] * dx + orientation.y[0] * dy + orientation.z[0] * dz,
    orientation.x[1] * dx + orientation.y[1] * dy + orientation.z[1] * dz,
    orientation.x[2] * dx + orientation.y[2] * dy + orientation.z[2] * dz
  ];
}

function addDirection(...vectors) {
  const out = [0, 0, 0];
  for (const vector of vectors) {
    const [x = 0, y = 0, z = 0] = Array.isArray(vector) ? vector : [0, 0, 0];
    out[0] += x;
    out[1] += y;
    out[2] += z;
  }
  const magnitude = Math.hypot(...out);
  if (magnitude < 1e-6) {
    return [0, 0, 1];
  }
  return out.map((component) => component / magnitude);
}

function faceDirectionForId(faceId) {
  return FACE_DIRECTION_BY_ID[faceId] || [0, 0, 1];
}

// Which cube element (face/edge/corner) currently faces the camera: the one
// whose projected direction has the largest +Z (toward-viewer) component, only
// reported as active when aligned within `minDot`.
function closestViewElementId(orientation, elements, minDot = -Infinity) {
  let bestId = "";
  let bestScore = -Infinity;
  for (const element of elements) {
    const projected = projectDirection(orientation, element.direction);
    if (projected[2] > bestScore) {
      bestScore = projected[2];
      bestId = element.id;
    }
  }
  return bestScore >= minDot ? bestId : "";
}

// Rotate a world direction by 90° about `axis` (Rodrigues rotation). Used by the
// navigation arrows to move to the adjacent view.
function rotateDirectionAbout(direction, axis) {
  const angle = Math.PI / 2;
  const [dx, dy, dz] = direction;
  const [ax, ay, az] = axis;
  const dot = dx * ax + dy * ay + dz * az;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cross = [
    ay * dz - az * dy,
    az * dx - ax * dz,
    ax * dy - ay * dx
  ];
  return [
    dx * cos + cross[0] * sin + ax * dot * (1 - cos),
    dy * cos + cross[1] * sin + ay * dot * (1 - cos),
    dz * cos + cross[2] * sin + az * dot * (1 - cos)
  ];
}

function normalizeVector(vector) {
  const magnitude = Math.hypot(...vector);
  if (magnitude < 1e-9) {
    return [0, 0, 1];
  }
  return vector.map((component) => component / magnitude);
}

function dotProduct(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function crossProduct(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function projectPoint(orientation, vertex) {
  const projected = projectDirection(orientation, vertex);
  return {
    x: VIEW_CUBE_PROJECT_CENTER.x + projected[0] * VIEW_CUBE_PROJECT_SCALE,
    y: VIEW_CUBE_PROJECT_CENTER.y - projected[1] * VIEW_CUBE_PROJECT_SCALE,
    depth: projected[2]
  };
}

/**
 * Project all visible facets (6 square faces, 12 edge bevel strips, 8 corner
 * triangles) of the chamfered die and sort far-to-near for painter's order.
 */
function buildChamferFacets(orientation) {
  const c = CHAMFER_RATIO;
  const facets = [];

  for (const face of CUBE_FACES) {
    const normal = faceDirectionForId(face.faceId);
    const normalProjected = projectDirection(orientation, normal);
    if (normalProjected[2] <= 0.01) {
      continue;
    }
    const { ex, ey } = FACE_LOCAL_AXES[face.faceId];
    const vertices3d = [
      [normal[0] - c * ex[0] - c * ey[0], normal[1] - c * ex[1] - c * ey[1], normal[2] - c * ex[2] - c * ey[2]],
      [normal[0] + c * ex[0] - c * ey[0], normal[1] + c * ex[1] - c * ey[1], normal[2] + c * ex[2] - c * ey[2]],
      [normal[0] + c * ex[0] + c * ey[0], normal[1] + c * ex[1] + c * ey[1], normal[2] + c * ex[2] + c * ey[2]],
      [normal[0] - c * ex[0] + c * ey[0], normal[1] - c * ex[1] + c * ey[1], normal[2] - c * ex[2] + c * ey[2]]
    ];
    const points = vertices3d.map((vertex) => projectPoint(orientation, vertex));
    const depth = points.reduce((sum, point) => sum + point.depth, 0) / points.length;
    const pEx = projectDirection(orientation, ex);
    const pEy = projectDirection(orientation, ey);
    const fcX = VIEW_CUBE_PROJECT_CENTER.x + normalProjected[0] * VIEW_CUBE_PROJECT_SCALE;
    const fcY = VIEW_CUBE_PROJECT_CENTER.y - normalProjected[1] * VIEW_CUBE_PROJECT_SCALE;
    const ex2X = pEx[0] * VIEW_CUBE_PROJECT_SCALE;
    const ex2Y = -pEx[1] * VIEW_CUBE_PROJECT_SCALE;
    const ey2X = pEy[0] * VIEW_CUBE_PROJECT_SCALE;
    const ey2Y = -pEy[1] * VIEW_CUBE_PROJECT_SCALE;
    facets.push({
      kind: "face",
      id: `face:${face.faceId}`,
      faceId: face.faceId,
      label: FACE_LABEL_BY_ID[face.faceId],
      title: FACE_TITLE_BY_ID[face.faceId],
      direction: normal,
      nz: normalProjected[2],
      points,
      depth,
      textMatrix: `matrix(${ex2X.toFixed(4)} ${ex2Y.toFixed(4)} ${ey2X.toFixed(4)} ${ey2Y.toFixed(4)} ${fcX.toFixed(4)} ${fcY.toFixed(4)})`
    });
  }

  for (const edge of CUBE_EDGES) {
    const na = faceDirectionForId(edge.a);
    const nb = faceDirectionForId(edge.b);
    const normal = addDirection(na, nb);
    const normalProjected = projectDirection(orientation, normal);
    if (normalProjected[2] <= 0.01) {
      continue;
    }
    const tangent = crossProduct(na, nb);
    const vertices3d = [
      [na[0] + c * nb[0] - c * tangent[0], na[1] + c * nb[1] - c * tangent[1], na[2] + c * nb[2] - c * tangent[2]],
      [na[0] + c * nb[0] + c * tangent[0], na[1] + c * nb[1] + c * tangent[1], na[2] + c * nb[2] + c * tangent[2]],
      [nb[0] + c * na[0] + c * tangent[0], nb[1] + c * na[1] + c * tangent[1], nb[2] + c * na[2] + c * tangent[2]],
      [nb[0] + c * na[0] - c * tangent[0], nb[1] + c * na[1] - c * tangent[1], nb[2] + c * na[2] - c * tangent[2]]
    ];
    const points = vertices3d.map((vertex) => projectPoint(orientation, vertex));
    const depth = points.reduce((sum, point) => sum + point.depth, 0) / points.length;
    facets.push({
      kind: "edge",
      id: edge.id,
      edge,
      title: edge.title,
      direction: normal,
      nz: normalProjected[2],
      points,
      depth
    });
  }

  for (const corner of CUBE_CORNERS) {
    const [f0, f1, f2] = corner.faces;
    const n0 = faceDirectionForId(f0);
    const n1 = faceDirectionForId(f1);
    const n2 = faceDirectionForId(f2);
    const normal = addDirection(n0, n1, n2);
    const normalProjected = projectDirection(orientation, normal);
    if (normalProjected[2] <= 0.01) {
      continue;
    }
    const vertices3d = [
      [n0[0] + c * n1[0] + c * n2[0], n0[1] + c * n1[1] + c * n2[1], n0[2] + c * n1[2] + c * n2[2]],
      [n1[0] + c * n0[0] + c * n2[0], n1[1] + c * n0[1] + c * n2[1], n1[2] + c * n0[2] + c * n2[2]],
      [n2[0] + c * n0[0] + c * n1[0], n2[1] + c * n0[1] + c * n1[1], n2[2] + c * n0[2] + c * n1[2]]
    ];
    const points = vertices3d.map((vertex) => projectPoint(orientation, vertex));
    const depth = points.reduce((sum, point) => sum + point.depth, 0) / points.length;
    facets.push({
      kind: "corner",
      id: `corner:${corner.vertex}`,
      corner: { ...corner, direction: normal },
      title: corner.title,
      direction: normal,
      nz: normalProjected[2],
      points,
      depth
    });
  }

  return facets.sort((a, b) => a.depth - b.depth);
}

function facetFillColor(facet, active, hovered) {
  const baseTone = facet.kind === "face"
    ? (facet.direction[2] > 0.5
      ? "var(--ui-viewcube-face-top, color-mix(in oklch, var(--sidebar) 96%, var(--sidebar-foreground)))"
      : "var(--ui-viewcube-face, color-mix(in oklch, var(--sidebar) 88%, var(--sidebar-foreground)))")
    : facet.kind === "edge"
      ? "var(--ui-viewcube-bevel, color-mix(in oklch, var(--sidebar) 78%, var(--sidebar-foreground)))"
      : "var(--ui-viewcube-corner, color-mix(in oklch, var(--sidebar) 68%, var(--sidebar-foreground)))";

  if (hovered) {
    return `color-mix(in oklch, var(--primary) 26%, ${baseTone})`;
  }
  if (active) {
    return `color-mix(in oklch, var(--primary) 14%, ${baseTone})`;
  }
  return baseTone;
}

const DRAG_THRESHOLD_PX = 3.5;

function usePointerDrag(onDrag) {
  const dragRef = useRef(null);
  const suppressNextClickRef = useRef(false);
  const onDragRef = useRef(onDrag);
  onDragRef.current = onDrag;

  const onPointerDown = useCallback((event) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    event.stopPropagation();
    suppressNextClickRef.current = false;
    const startX = event.clientX;
    const startY = event.clientY;
    dragRef.current = {
      pointerId: event.pointerId,
      startX,
      startY,
      lastX: startX,
      lastY: startY,
      dragged: false,
      captured: false
    };
  }, []);

  const onPointerMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    if (!drag.dragged) {
      const totalDistance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (totalDistance <= DRAG_THRESHOLD_PX) {
        return;
      }
      drag.dragged = true;
      suppressNextClickRef.current = true;
      if (!drag.captured) {
        event.currentTarget.setPointerCapture?.(drag.pointerId);
        drag.captured = true;
      }
    }
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      onDragRef.current?.(dx, dy);
    }
  }, []);

  const endDrag = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    if (drag.captured) {
      event.currentTarget?.releasePointerCapture?.(drag.pointerId);
    }
    if (drag.dragged) {
      setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
    }
    dragRef.current = null;
  }, []);

  const onClickCapture = useCallback((event) => {
    if (!suppressNextClickRef.current) {
      return;
    }
    suppressNextClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
    onPointerLeave: endDrag,
    onClickCapture
  };
}

export default function ViewPlaneControl({
  showViewPlane,
  previewMode,
  isLoading,
  meshData,
  viewPlaneOffsetRight,
  viewPlaneOffsetTop = 16,
  viewPlaneVerticalCenter = false,
  activeViewPlaneFace,
  viewPlaneOrientation,
  viewerTheme,
  compact = false,
  variant = "3d",
  viewPlaneSize,
  viewPlaneHeader = null,
  activateViewPlaneFace,
  activateDefaultViewPlane,
  onViewCubeDrag,
  onViewCubeNavigate
}) {
  const [hoveredNodeId, setHoveredNodeId] = useState("");
  const [hovered, setHovered] = useState(false);

  // React hooks rule: every hook must run before any conditional return, and
  // the same number must run on every render. Dragging the cube rotates the
  // camera, so the drag pointer handlers are created unconditionally here.
  const dragHandlers = usePointerDrag((dx, dy) => {
    // Map horizontal drag to azimuth (around world up), vertical to polar.
    const azimuthDelta = -dx * 0.012;
    const polarDelta = -dy * 0.012;
    onViewCubeDrag?.(azimuthDelta, polarDelta);
  });

  if (!showViewPlane || previewMode || isLoading || !meshData) {
    return null;
  }

  const orientation = normalizeOrientation(viewPlaneOrientation);
  const is2d = variant === "2d";
  const customViewPlaneSize = !compact && !is2d
    ? normalizeCssLength(viewPlaneSize, VIEW_CUBE_SIZE)
    : "";
  const viewPlaneSizeClasses = compact || is2d ? "h-20 w-20" : "";
  const viewPlaneSizeStyle = customViewPlaneSize
    ? { width: customViewPlaneSize, height: customViewPlaneSize }
    : undefined;
  const viewPlaneSurfaceClasses = is2d
    ? "cad-glass-surface pointer-events-auto relative rounded-md border border-sidebar-border text-sidebar-foreground shadow-sm transition duration-150"
    : "pointer-events-auto relative text-sidebar-foreground transition duration-150";
  const viewPlaneLabel = is2d ? "2D 视图选择器" : "视角选择器";
  const normalizedTopOffset = typeof viewPlaneOffsetTop === "number"
    ? `${viewPlaneOffsetTop}px`
    : viewPlaneOffsetTop;
  // Vertical placement: either a fixed top offset or centered on the right edge.
  const viewPlaneAnchorStyle = viewPlaneVerticalCenter
    ? { right: `${viewPlaneOffsetRight}px`, top: "50%", transform: "translateY(-50%)" }
    : { right: `${viewPlaneOffsetRight}px`, top: normalizedTopOffset };
  const centerHovered = hoveredNodeId === "__default__";

  // 2D mode keeps the original compact crosshair selector.
  if (is2d) {
    return (
      <div
        className="pointer-events-none absolute z-30 flex flex-col items-end gap-1"
        style={viewPlaneAnchorStyle}
      >
        <div
          className={`${viewPlaneSurfaceClasses} ${viewPlaneSizeClasses}`}
          style={viewPlaneSizeStyle}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
        >
          <svg className="absolute inset-0 h-full w-full focus-within:outline-solid focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-ring/70" viewBox="0 0 100 100" role="group" aria-label={viewPlaneLabel}>
            <defs>
              <radialGradient id="view-sphere-shell" cx="34%" cy="28%" r="74%">
                <stop offset="0%" stopColor="var(--sidebar)" />
                <stop offset="100%" stopColor="var(--sidebar)" />
              </radialGradient>
            </defs>
            <rect x="15" y="15" width="70" height="70" rx="8" fill="url(#view-sphere-shell)" stroke="var(--sidebar-border)" strokeWidth="0.75" />
            <line x1="22" y1="50" x2="78" y2="50" fill="none" stroke="color-mix(in oklch, var(--sidebar-foreground) 18%, transparent)" strokeWidth="1" strokeLinecap="round" />
            <line x1="50" y1="22" x2="50" y2="78" fill="none" stroke="color-mix(in oklch, var(--sidebar-foreground) 18%, transparent)" strokeWidth="1" strokeLinecap="round" />
            <g
              role="button"
              tabIndex={0}
              aria-label="适配 2D 视图"
              className="group cursor-pointer"
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              onPointerEnter={() => setHoveredNodeId("__default__")}
              onPointerLeave={() => setHoveredNodeId((current) => (current === "__default__" ? "" : current))}
              onFocus={() => setHoveredNodeId("__default__")}
              onBlur={() => setHoveredNodeId((current) => (current === "__default__" ? "" : current))}
              onClick={(event) => {
                event.stopPropagation();
                activateDefaultViewPlane?.();
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                activateDefaultViewPlane?.();
              }}
            >
              <circle cx="50" cy="50" r="11.4" fill="transparent" stroke="none" />
              <circle
                cx="50"
                cy="50"
                r="11.4"
                className="transition-opacity duration-150"
                opacity={centerHovered ? 1 : 0}
                fill="color-mix(in oklch, var(--sidebar-foreground) 18%, transparent)"
                stroke="color-mix(in oklch, var(--sidebar-foreground) 85%, transparent)"
                strokeWidth="1.1"
              />
              <circle
                cx="50"
                cy="50"
                r={centerHovered ? 7.6 : 7}
                className="transition-[r] duration-150 ease-out"
                fill="var(--sidebar-foreground)"
                stroke="var(--sidebar-foreground)"
                strokeWidth="1.05"
              />
            </g>
          </svg>
        </div>
      </div>
    );
  }

  // --- Dynamic 3D Chamfered ViewCube ---------------------------------------
  // Project all visible faces, 45° bevel edges, and corner triangles through
  // the live camera orientation into a 100x100 viewBox.
  const visibleFacets = buildChamferFacets(orientation);
  const highlightedElementId = closestViewElementId(
    orientation,
    visibleFacets.map((facet) => ({ id: facet.id, direction: facet.direction })),
    VIEW_PLANE_ACTIVE_DOT_THRESHOLD
  );

  const activateFace = (faceId) => {
    activateViewPlaneFace?.(faceId);
  };
  const activateEdge = (edge) => {
    onViewCubeNavigate?.(edge.direction, ORIENTATION_FALLBACK.z);
  };
  const activateCorner = (corner) => {
    onViewCubeNavigate?.(corner.direction, ORIENTATION_FALLBACK.z);
  };
  const activateFacet = (facet) => {
    if (facet.kind === "face") {
      activateFace(facet.faceId);
    } else if (facet.kind === "edge") {
      activateEdge({ ...facet.edge, direction: facet.direction });
    } else {
      activateCorner(facet.corner);
    }
  };

  // Arrow navigation, matching standard CAD ViewCube:
  //   - left/right: rotate 90° around the world up axis (Z).
  //   - up/down: rotate 90° around the camera's right axis (screen-horizontal).
  // `orientation` here is the inverse camera rotation (world axes expressed in
  // camera space), so the camera basis vectors in world space are the ROWS of
  // that matrix: right = row 0, up = row 1, view direction = row 2.
  const activateNavArrow = (arrow) => {
    const cameraRight = [orientation.x[0], orientation.y[0], orientation.z[0]]; // camera X in world
    const cameraUp = [orientation.x[1], orientation.y[1], orientation.z[1]];    // camera Y in world
    const viewDirection = [orientation.x[2], orientation.y[2], orientation.z[2]]; // camera Z in world
    const worldUp = [0, 0, 1];
    const atWorldPole = Math.abs(dotProduct(viewDirection, worldUp)) > 0.99;
    const upSign = dotProduct(cameraUp, worldUp) >= 0 ? 1 : -1;
    const horizontalAxis = atWorldPole
      ? cameraUp
      : [worldUp[0] * upSign, worldUp[1] * upSign, worldUp[2] * upSign];

    let axis;
    if (arrow.direction === "right") {
      axis = horizontalAxis;
    } else if (arrow.direction === "left") {
      axis = [-horizontalAxis[0], -horizontalAxis[1], -horizontalAxis[2]];
    } else if (arrow.direction === "up") {
      // -90° around the right axis (tilt up, allowing free tumble past poles)
      axis = [-cameraRight[0], -cameraRight[1], -cameraRight[2]];
    } else {
      // +90° around the right axis (tilt down, allowing free tumble past poles)
      axis = [cameraRight[0], cameraRight[1], cameraRight[2]];
    }

    const nextDirection = normalizeVector(rotateDirectionAbout(viewDirection, axis));
    const nextUp = normalizeVector(rotateDirectionAbout(cameraUp, axis));
    onViewCubeNavigate?.(nextDirection, nextUp);
  };

  const cubeOpacity = hovered ? VIEW_CUBE_HOVER_OPACITY : VIEW_CUBE_REST_OPACITY;
  const polygonPoints = (points) => points
    .map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(" ");
  const seamStroke = "var(--cad-scene-backdrop, var(--background))";
  const accentFacet = visibleFacets.find((facet) => facet.id === hoveredNodeId)
    || visibleFacets.find((facet) => facet.id === highlightedElementId)
    || null;

  return (
    <div
      className="pointer-events-none absolute z-30 flex flex-col items-end gap-1"
      style={viewPlaneAnchorStyle}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {viewPlaneHeader ? (
        <div
          className="pointer-events-auto"
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
        >
          {viewPlaneHeader}
        </div>
      ) : null}
      <div
        className={`${viewPlaneSurfaceClasses} ${viewPlaneSizeClasses} cursor-grab touch-none active:cursor-grabbing`}
        style={{
          ...viewPlaneSizeStyle,
          opacity: cubeOpacity,
          transition: "opacity 200ms ease-out"
        }}
        {...dragHandlers}
      >
        <svg className="absolute inset-0 h-full w-full overflow-visible outline-none has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-ring/70" viewBox="0 0 100 100" role="group" aria-label={viewPlaneLabel}>
          {/* Chamfered die facets (faces, 45° edge bevels, corner triangles), far to near */}
          {visibleFacets.map((facet) => {
            const active = highlightedElementId === facet.id;
            const hoveredFacet = hoveredNodeId === facet.id;
            const fill = facetFillColor(facet, active, hoveredFacet);
            const textColor = active || hoveredFacet
              ? "var(--primary)"
              : "color-mix(in oklch, var(--sidebar-foreground) 90%, transparent)";
            return (
              <g
                key={facet.id}
                role="button"
                tabIndex={0}
                aria-label={facet.title}
                aria-current={active ? "true" : undefined}
                className="group cursor-pointer outline-none focus:outline-none"
                onPointerEnter={() => setHoveredNodeId(facet.id)}
                onPointerMove={() => setHoveredNodeId(facet.id)}
                onPointerLeave={() => setHoveredNodeId((current) => (current === facet.id ? "" : current))}
                onMouseEnter={() => setHoveredNodeId(facet.id)}
                onMouseMove={() => setHoveredNodeId(facet.id)}
                onMouseLeave={() => setHoveredNodeId((current) => (current === facet.id ? "" : current))}
                onFocus={(event) => {
                  if (event.currentTarget.matches?.(":focus-visible")) {
                    setHoveredNodeId(facet.id);
                  }
                }}
                onBlur={() => setHoveredNodeId((current) => (current === facet.id ? "" : current))}
                onClick={(event) => {
                  event.stopPropagation();
                  activateFacet(facet);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  activateFacet(facet);
                }}
              >
                <polygon
                  points={polygonPoints(facet.points)}
                  fill={fill}
                  stroke={seamStroke}
                  strokeWidth={0.7}
                  strokeLinejoin="round"
                  style={{
                    transition: "fill 120ms ease-out"
                  }}
                />
                {facet.kind === "face" ? (
                  <text
                    x="0"
                    y="0"
                    transform={facet.textMatrix}
                    textAnchor="middle"
                    dominantBaseline="central"
                    className="select-none font-semibold"
                    fill={textColor}
                    opacity={active || hoveredFacet ? 1 : facet.nz < 0.3 ? 0.55 : 0.96}
                    fontSize={0.5}
                    stroke="none"
                    pointerEvents="none"
                    aria-hidden="true"
                  >
                    {facet.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Crisp highlight outline rendered on top so adjacent seams never clip it */}
          {accentFacet ? (
            <polygon
              points={polygonPoints(accentFacet.points)}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={hoveredNodeId === accentFacet.id ? 1.05 : 0.85}
              strokeLinejoin="round"
              pointerEvents="none"
              aria-hidden="true"
            />
          ) : null}

          {/* Navigation arrows around the cube: rotate the camera 90° to the
              adjacent view. Left/right orbit around world-up (azimuth); up/down
              tilt the polar angle. */}
          {NAV_ARROWS.map((arrow) => {
            const hoveredArrow = hoveredNodeId === arrow.id;
            const arrowOpacity = hoveredArrow ? 1 : hovered ? 0.8 : 0.38;
            return (
              <g
                key={arrow.id}
                role="button"
                tabIndex={0}
                aria-label={arrow.title}
                className="group cursor-pointer outline-none focus:outline-none"
                opacity={arrowOpacity}
                style={{
                  transition: "opacity 140ms ease-out"
                }}
                onPointerEnter={() => setHoveredNodeId(arrow.id)}
                onPointerMove={() => setHoveredNodeId(arrow.id)}
                onPointerLeave={() => setHoveredNodeId((current) => (current === arrow.id ? "" : current))}
                onMouseEnter={() => setHoveredNodeId(arrow.id)}
                onMouseMove={() => setHoveredNodeId(arrow.id)}
                onMouseLeave={() => setHoveredNodeId((current) => (current === arrow.id ? "" : current))}
                onFocus={(event) => {
                  if (event.currentTarget.matches?.(":focus-visible")) {
                    setHoveredNodeId(arrow.id);
                  }
                }}
                onBlur={() => setHoveredNodeId((current) => (current === arrow.id ? "" : current))}
                onClick={(event) => {
                  event.stopPropagation();
                  activateNavArrow(arrow);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  activateNavArrow(arrow);
                }}
              >
                <circle
                  cx={arrow.cx}
                  cy={arrow.cy}
                  r="7.5"
                  fill={hoveredArrow ? "color-mix(in oklch, var(--primary) 14%, transparent)" : "transparent"}
                  stroke="none"
                />
                <path
                  d={arrow.chevron}
                  fill="none"
                  stroke={hoveredArrow ? "var(--primary)" : "var(--sidebar-foreground)"}
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  pointerEvents="none"
                />
              </g>
            );
          })}

        </svg>
      </div>
    </div>
  );
}
