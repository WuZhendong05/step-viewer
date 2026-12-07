// 测量模式交互 Hook（平行于 useViewerPicking / useViewerDrawingOverlay，零侵入现有拾取）。
//
// 仅在 measureEnabled=true 且非 previewMode 时接管光标悬停捕捉与短按点击落点；
// 左键拖拽旋转、右键平移、滚轮缩放仍由 orbitControls 照常处理。

import { useEffect, useRef } from "react";
import { pointVisibleByClipPlane } from "cadjs/lib/viewer/clipPlane";
import { screenLimitedPickThreshold } from "cadjs/lib/viewer/pickingThresholds";
import {
  MEASUREMENT_SNAP_MODE,
  SNAP_THRESHOLDS_PX,
  resolveMeasurementSnap
} from "../measurementSnap";
import { projectLocalPointToScreen } from "../measurementOverlayGeometry";
import { shouldRaycastRecordForPick } from "./partPicking";

const TAP_SLOP_PX = 5;
const HOVER_MIN_MOVE_PX = 2;
const EDGE_OCCLUSION_EPSILON_FACTOR = 0.75;
const EDGE_OCCLUSION_EPSILON_MIN = 0.08;

function extractEdgeSamples(selectorRuntime, edgeReference) {
  const proxy = selectorRuntime?.proxy || {};
  const segmentStart = Number(edgeReference?.pickData?.segmentStart || 0);
  const segmentCount = Number(edgeReference?.pickData?.segmentCount || 0);
  if (!(proxy.edgePositions instanceof Float32Array) || !(proxy.edgeIndices instanceof Uint32Array) || segmentCount <= 0) {
    return [];
  }
  const points = [];
  const stride = Math.max(1, Math.floor(segmentCount / 32));
  for (let s = 0; s < segmentCount; s += stride) {
    const idx = proxy.edgeIndices[(segmentStart + s) * 2] * 3;
    if (idx + 2 < proxy.edgePositions.length) {
      points.push([
        proxy.edgePositions[idx],
        proxy.edgePositions[idx + 1],
        proxy.edgePositions[idx + 2]
      ]);
    }
  }
  const lastIdx = proxy.edgeIndices[((segmentStart + segmentCount - 1) * 2) + 1] * 3;
  if (lastIdx + 2 < proxy.edgePositions.length) {
    points.push([
      proxy.edgePositions[lastIdx],
      proxy.edgePositions[lastIdx + 1],
      proxy.edgePositions[lastIdx + 2]
    ]);
  }
  return points;
}

function extractFaceSamples(selectorRuntime, faceReference) {
  const proxy = selectorRuntime?.proxy || {};
  const triangleStart = Number(faceReference?.pickData?.triangleStart || 0);
  const triangleCount = Number(faceReference?.pickData?.triangleCount || 0);
  if (!(proxy.facePositions instanceof Float32Array) || !(proxy.faceIndices instanceof Uint32Array) || triangleCount <= 0) {
    return [];
  }
  const points = [];
  const seenVertices = new Set();
  const maxUniquePoints = 240;
  // 小面全量提取所有三角形的 3 个顶点，避免仅取 v0 遗漏边界顶点；大面按步长均匀采样
  const stride = triangleCount <= 120 ? 1 : Math.max(1, Math.floor(triangleCount / 120));
  for (let t = 0; t < triangleCount && points.length < maxUniquePoints; t += stride) {
    const base = (triangleStart + t) * 3;
    for (let k = 0; k < 3; k += 1) {
      const rawIdx = proxy.faceIndices[base + k];
      if (seenVertices.has(rawIdx)) {
        continue;
      }
      const vIdx = rawIdx * 3;
      if (vIdx + 2 < proxy.facePositions.length) {
        seenVertices.add(rawIdx);
        points.push([
          proxy.facePositions[vIdx],
          proxy.facePositions[vIdx + 1],
          proxy.facePositions[vIdx + 2]
        ]);
        if (points.length >= maxUniquePoints) {
          break;
        }
      }
    }
  }
  return points;
}

function extractTriangleLocalVertices(THREE, modelGroup, intersection) {
  const face = intersection?.face;
  const mesh = intersection?.object;
  const positions = mesh?.geometry?.getAttribute?.("position");
  if (!face || !mesh || !positions || !THREE?.Vector3 || !modelGroup?.worldToLocal) {
    return null;
  }
  const out = [];
  for (const idx of [face.a, face.b, face.c]) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= positions.count) {
      continue;
    }
    const v = new THREE.Vector3(positions.getX(idx), positions.getY(idx), positions.getZ(idx));
    v.applyMatrix4(mesh.matrixWorld);
    modelGroup.worldToLocal(v);
    out.push([v.x, v.y, v.z]);
  }
  return out.length ? out : null;
}

export function useViewerMeasurement({
  runtimeRef,
  mountRef,
  sceneMountRef = null,
  measureEnabled = false,
  previewMode = false,
  selectorRuntime = null,
  hiddenPartIds = [],
  focusedPartId = "",
  snapMode = MEASUREMENT_SNAP_MODE.AUTO,
  onHoverSnapChange,
  onPickTarget,
  onClickEmpty,
  viewerReadyTick = 0
}) {
  const selectorRuntimeRef = useRef(selectorRuntime);
  const hiddenPartIdsRef = useRef(hiddenPartIds);
  const focusedPartIdRef = useRef(focusedPartId);
  const snapModeRef = useRef(snapMode);
  const onHoverSnapChangeRef = useRef(onHoverSnapChange);
  const onPickTargetRef = useRef(onPickTarget);
  const onClickEmptyRef = useRef(onClickEmpty);

  selectorRuntimeRef.current = selectorRuntime;
  hiddenPartIdsRef.current = hiddenPartIds;
  focusedPartIdRef.current = focusedPartId;
  snapModeRef.current = snapMode;
  onHoverSnapChangeRef.current = onHoverSnapChange;
  onPickTargetRef.current = onPickTarget;
  onClickEmptyRef.current = onClickEmpty;

  useEffect(() => {
    const runtime = runtimeRef.current;
    const container = mountRef.current;
    if (!measureEnabled || previewMode || !runtime || !container) {
      onHoverSnapChangeRef.current?.(null);
      return undefined;
    }

    const sceneMount = sceneMountRef?.current || null;
    const pointerDown = { active: false, x: 0, y: 0, button: -1 };
    const hoverState = { rafId: 0, clientX: 0, clientY: 0, lastX: NaN, lastY: NaN };

    function isSceneTarget(target) {
      if (!(target instanceof Node)) {
        return false;
      }
      if (sceneMount?.contains(target)) {
        return true;
      }
      return target === container;
    }

    function filterClipped(intersections) {
      if (!runtime.clipState?.enabled || !runtime.clipPlane) {
        return intersections;
      }
      return intersections.filter((hit) => hit?.point && pointVisibleByClipPlane(hit.point, runtime.clipPlane));
    }

    function computeSnapAt(clientX, clientY) {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height || !runtime.camera || !runtime.modelGroup || !runtime.raycaster) {
        return null;
      }
      const cursor = { x: clientX - rect.left, y: clientY - rect.top };
      runtime.pointer.x = ((cursor.x / rect.width) * 2) - 1;
      runtime.pointer.y = -((cursor.y / rect.height) * 2) + 1;
      runtime.modelGroup.updateWorldMatrix(true, true);
      runtime.raycaster.setFromCamera(runtime.pointer, runtime.camera);

      const hiddenSet = new Set((hiddenPartIdsRef.current || []).map((id) => String(id || "").trim()).filter(Boolean));
      const focusedSet = new Set(
        Array.isArray(focusedPartIdRef.current)
          ? focusedPartIdRef.current.map((id) => String(id || "").trim()).filter(Boolean)
          : String(focusedPartIdRef.current || "").trim()
            ? [String(focusedPartIdRef.current).trim()]
            : []
      );
      const isReferenceVisible = (ref) => {
        if (!ref) {
          return false;
        }
        const partId = String(ref.partId || "").trim();
        if (partId && hiddenSet.has(partId)) {
          return false;
        }
        if (focusedSet.size && (!partId || !focusedSet.has(partId))) {
          return false;
        }
        return true;
      };
      const visibleMeshes = (runtime.displayRecords || [])
        .filter((record) => shouldRaycastRecordForPick(record, { hiddenIds: hiddenSet, focusIds: focusedSet }))
        .map((record) => record.mesh)
        .filter(Boolean);

      const modelHits = visibleMeshes.length
        ? filterClipped(runtime.raycaster.intersectObjects(visibleMeshes, false))
        : [];
      const firstHit = modelHits[0] || null;
      let hitLocalPoint = firstHit?.point
        ? (() => {
          const p = firstHit.point.clone();
          runtime.modelGroup.worldToLocal(p);
          return [p.x, p.y, p.z];
        })()
        : null;

      const sr = selectorRuntimeRef.current;
      let faceReference = null;
      if (sr && firstHit) {
        const triIndex = Number(firstHit.faceIndex);
        const faceIds = firstHit.object?.userData?.faceIds;
        const rowIndex = Number.isInteger(triIndex) ? Number(faceIds?.[triIndex]) : NaN;
        if (Number.isInteger(rowIndex)) {
          const candidate = sr.faceReferenceByRowIndex?.get?.(rowIndex) || null;
          if (isReferenceVisible(candidate)) {
            faceReference = candidate;
          }
        }
      }
      if (sr && !faceReference && visibleMeshes.length && runtime.facePickMesh) {
        const pickHits = filterClipped(runtime.raycaster.intersectObject(runtime.facePickMesh, false));
        for (const pickHit of pickHits) {
          const triIndex = Number(pickHit?.faceIndex);
          const rowIndex = Number.isInteger(triIndex) ? Number(runtime.facePickMesh.userData?.faceIds?.[triIndex]) : NaN;
          if (!Number.isInteger(rowIndex)) {
            continue;
          }
          const candidate = sr.faceReferenceByRowIndex?.get?.(rowIndex) || null;
          if (!isReferenceVisible(candidate)) {
            continue;
          }
          faceReference = candidate;
          if (!hitLocalPoint && pickHit?.point) {
            const p = pickHit.point.clone();
            runtime.modelGroup.worldToLocal(p);
            hitLocalPoint = [p.x, p.y, p.z];
          }
          break;
        }
      }

      // 射线拾取拓扑边
      let edgeCandidate = null;
      if (sr && runtime.edgePickLines) {
        const threshold = screenLimitedPickThreshold({
          baseThreshold: runtime.edgePickThreshold || 1,
          maxScreenDistancePx: SNAP_THRESHOLDS_PX.EDGE,
          camera: runtime.camera,
          viewportHeight: rect.height || 1,
          referenceDistance: firstHit?.distance || runtime.modelRadius || 100
        });
        if (runtime.raycaster.params?.Line) {
          runtime.raycaster.params.Line.threshold = threshold;
        }
        let edgeHits = filterClipped(runtime.raycaster.intersectObject(runtime.edgePickLines, false));
        if (firstHit && Number.isFinite(firstHit.distance)) {
          const allowance = Math.max(EDGE_OCCLUSION_EPSILON_MIN, threshold * EDGE_OCCLUSION_EPSILON_FACTOR);
          edgeHits = edgeHits.filter((hit) => Number(hit.distance) <= firstHit.distance + allowance);
        }
        let best = null;
        for (const hit of edgeHits) {
          if (!hit?.point) {
            continue;
          }
          const local = hit.point.clone();
          runtime.modelGroup.worldToLocal(local);
          const projected = projectLocalPointToScreen({
            THREE: runtime.THREE,
            camera: runtime.camera,
            modelGroup: runtime.modelGroup,
            point: [local.x, local.y, local.z],
            width: rect.width,
            height: rect.height
          });
          if (!projected) {
            continue;
          }
          const distPx = Math.hypot(projected.x - cursor.x, projected.y - cursor.y);
          if (distPx > SNAP_THRESHOLDS_PX.EDGE) {
            continue;
          }
          const segIndex = Math.floor(Number(hit.index) / 2);
          const rowIndex = Number(runtime.edgePickLines.userData?.edgeIds?.[segIndex]);
          const ref = Number.isInteger(rowIndex) ? sr.edgeReferenceByRowIndex?.get?.(rowIndex) : null;
          if (!isReferenceVisible(ref)) {
            continue;
          }
          if (!best || distPx < best.screenDistance) {
            best = {
              reference: ref,
              screenDistance: distPx,
              hitPoint: [local.x, local.y, local.z]
            };
          }
        }
        edgeCandidate = best;
      }

      // 收集命中面的邻接边（供圆心/端点/中点磁吸捕捉）
      const adjacentEdges = [];
      if (sr && faceReference?.pickData?.adjacentSelectors?.length) {
        for (const sel of faceReference.pickData.adjacentSelectors) {
          const edgeRef = sr.referenceByDisplaySelector?.get?.(sel) || sr.referenceByNormalizedSelector?.get?.(sel);
          if (isReferenceVisible(edgeRef)) {
            adjacentEdges.push(edgeRef);
          }
        }
      }

      const meshTriangleVertices = !sr && firstHit
        ? extractTriangleLocalVertices(runtime.THREE, runtime.modelGroup, firstHit)
        : null;

      return resolveMeasurementSnap({
        cursor,
        projectPoint: (pt) => projectLocalPointToScreen({
          THREE: runtime.THREE,
          camera: runtime.camera,
          modelGroup: runtime.modelGroup,
          point: pt,
          width: rect.width,
          height: rect.height
        }),
        hitSurfacePoint: hitLocalPoint,
        faceReference,
        edgeCandidate,
        adjacentEdges,
        meshTriangleVertices,
        snapMode: snapModeRef.current,
        getEdgeSamplePoints: (edgeRef) => extractEdgeSamples(sr, edgeRef),
        getFaceSamplePoints: (faceRef) => extractFaceSamples(sr, faceRef)
      });
    }

    function flushHover() {
      hoverState.rafId = 0;
      if (runtime.interactionState?.active) {
        onHoverSnapChangeRef.current?.(null);
        return;
      }
      hoverState.lastX = hoverState.clientX;
      hoverState.lastY = hoverState.clientY;
      const snap = computeSnapAt(hoverState.clientX, hoverState.clientY);
      container.style.cursor = snap ? "crosshair" : "default";
      onHoverSnapChangeRef.current?.(snap);
    }

    function handlePointerMove(event) {
      if (!isSceneTarget(event.target)) {
        return;
      }
      if (event.buttons !== 0) {
        onHoverSnapChangeRef.current?.(null);
        return;
      }
      hoverState.clientX = event.clientX;
      hoverState.clientY = event.clientY;
      if (
        Number.isFinite(hoverState.lastX) &&
        Number.isFinite(hoverState.lastY) &&
        Math.hypot(event.clientX - hoverState.lastX, event.clientY - hoverState.lastY) < HOVER_MIN_MOVE_PX
      ) {
        return;
      }
      if (!hoverState.rafId) {
        hoverState.rafId = window.requestAnimationFrame(flushHover);
      }
    }

    function handlePointerDown(event) {
      if (event.button !== 0 || !isSceneTarget(event.target)) {
        return;
      }
      pointerDown.active = true;
      pointerDown.x = event.clientX;
      pointerDown.y = event.clientY;
      pointerDown.button = event.button;
    }

    function handlePointerUp(event) {
      if (!pointerDown.active || event.button !== 0) {
        return;
      }
      const moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y);
      pointerDown.active = false;
      if (moved > TAP_SLOP_PX) {
        return;
      }
      const snap = computeSnapAt(event.clientX, event.clientY);
      if (snap) {
        onPickTargetRef.current?.(snap);
      } else {
        onClickEmptyRef.current?.();
      }
    }

    function handlePointerLeave() {
      pointerDown.active = false;
      if (hoverState.rafId) {
        window.cancelAnimationFrame(hoverState.rafId);
        hoverState.rafId = 0;
      }
      container.style.cursor = "";
      onHoverSnapChangeRef.current?.(null);
    }

    container.addEventListener("pointermove", handlePointerMove);
    container.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointerup", handlePointerUp);
    container.addEventListener("pointerleave", handlePointerLeave);

    return () => {
      if (hoverState.rafId) {
        window.cancelAnimationFrame(hoverState.rafId);
      }
      container.style.cursor = "";
      container.removeEventListener("pointermove", handlePointerMove);
      container.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointerup", handlePointerUp);
      container.removeEventListener("pointerleave", handlePointerLeave);
      onHoverSnapChangeRef.current?.(null);
    };
  }, [measureEnabled, previewMode, runtimeRef, mountRef, sceneMountRef, viewerReadyTick]);
}
