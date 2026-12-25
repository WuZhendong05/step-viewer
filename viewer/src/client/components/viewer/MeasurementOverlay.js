// 测量 3D 尺寸标尺与特征捕捉的屏幕空间叠加层。
//
// 底层 SVG (pointer-events-none) 画捕捉符号、轴线、尺寸线与箭头；
// 上层 HTML 药丸标签清晰可读，点击可直接选中对应测量条目。

import { useEffect, useRef, useState } from "react";
import { MEASUREMENT_SNAP_KIND } from "cadjs/lib/viewer/measurementMath";
import { computeElbowLeaderPath } from "./measurementOverlayGeometry";

const MEASURE_ARROW_ID = "cadMeasureDimArrow";
const MEASURE_ARROW_ACTIVE_ID = "cadMeasureDimArrowActive";

const COLOR_DEFAULT = "#0EA5E9"; // 工程青，区别于高亮蓝(#4f9dff)与包围盒琥珀(#BA7517)
const COLOR_ACTIVE = "#F97316";  // 选中态橙色
const COLOR_PREVIEW = "#38BDF8";
const COLOR_SNAP = "#10B981";    // 捕捉/端点球/交线/原点高亮绿
const COLOR_LEADER = "var(--ui-measure-leader, #1e293b)"; // 浅色墨黑、深色自动反白浅灰银
const LEADER_DASH = "6 4";       // 疏朗虚线节奏
const DRAG_THRESHOLD_PX = 3;

function splitOverlayLabelParts(text) {
  const raw = String(text || "").trim();
  if (!raw) {
    return { approx: false, prefix: "", number: "", unit: "" };
  }
  let rest = raw;
  let approx = false;
  if (rest.startsWith("≈")) {
    approx = true;
    rest = rest.slice(1).trim();
  }
  const match = rest.match(/^(SØ|SR|Ø|R)?\s*(-?\d+(?:\.\d+)?)\s*(mm²|in²|mm|in|°)?$/);
  if (!match) {
    return { approx, prefix: "", number: rest, unit: "" };
  }
  return {
    approx,
    prefix: match[1] || "",
    number: match[2] || rest,
    unit: match[3] || ""
  };
}
const AXIS_COLORS = Object.freeze({
  x: "var(--ui-axis-x, #dc2626)", // 红 dx（与世界/摆正坐标系统一工程色）
  y: "var(--ui-axis-y, #16a34a)", // 绿 dy
  z: "var(--ui-axis-z, #2563eb)"  // 蓝 dz
});

function getSnapSemanticColor(marker) {
  const kind = marker?.snapKind;
  if (kind === MEASUREMENT_SNAP_KIND.FACE) {
    return "var(--ui-snap-face, #0284c7)";
  }
  if (kind === MEASUREMENT_SNAP_KIND.EDGE) {
    return "var(--ui-snap-edge, #7c3aed)";
  }
  if (kind === MEASUREMENT_SNAP_KIND.ENDPOINT || kind === MEASUREMENT_SNAP_KIND.MESH_VERTEX) {
    return "var(--ui-snap-endpoint, #d97706)";
  }
  if (kind === MEASUREMENT_SNAP_KIND.MIDPOINT) {
    return "var(--ui-snap-midpoint, #059669)";
  }
  if (kind === MEASUREMENT_SNAP_KIND.CENTER) {
    return "var(--ui-snap-center, #0891b2)";
  }
  return COLOR_SNAP;
}

function SnapMiniIcon({ marker }) {
  const sub = String(marker?.subType || marker?.snapKind || "").toLowerCase();
  if (sub === "cylinder" || sub === "cone") {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <ellipse cx="8" cy="4.2" rx="4.6" ry="2" />
        <path d="M3.4 4.2v7.6c0 1.1 2.05 2 4.6 2s4.6-.9 4.6-2V4.2" />
      </svg>
    );
  }
  if (sub === "sphere" || sub === "torus") {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <circle cx="8" cy="8" r="5" />
        <ellipse cx="8" cy="8" rx="5" ry="2.1" />
      </svg>
    );
  }
  if (sub === "plane" || sub === MEASUREMENT_SNAP_KIND.FACE) {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <polygon points="2.5,5.5 10.5,2.8 13.5,10.5 5.5,13.2" fill="currentColor" fillOpacity="0.18" />
      </svg>
    );
  }
  if (sub === "circle" || sub === "ellipse") {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <circle cx="8" cy="8" r="5" />
      </svg>
    );
  }
  if (sub === "line" || sub === MEASUREMENT_SNAP_KIND.EDGE) {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <line x1="3" y1="13" x2="13" y2="3" />
        <circle cx="3" cy="13" r="1.4" fill="currentColor" stroke="none" />
        <circle cx="13" cy="3" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (sub === MEASUREMENT_SNAP_KIND.ENDPOINT || sub === MEASUREMENT_SNAP_KIND.MESH_VERTEX) {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <rect x="4" y="4" width="8" height="8" rx="1" />
      </svg>
    );
  }
  if (sub === MEASUREMENT_SNAP_KIND.MIDPOINT) {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <polygon points="8,2.5 13.5,8 8,13.5 2.5,8" />
      </svg>
    );
  }
  if (sub === MEASUREMENT_SNAP_KIND.CENTER) {
    return (
      <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="8" cy="8" r="3.6" />
        <line x1="8" y1="1.8" x2="8" y2="14.2" />
        <line x1="1.8" y1="8" x2="14.2" y2="8" />
      </svg>
    );
  }
  return (
    <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="8" cy="8" r="3.2" />
    </svg>
  );
}

function SnapGlyph({ marker, color }) {
  if (!marker) {
    return null;
  }
  const { x, y, snapKind } = marker;
  const resolvedColor = color || getSnapSemanticColor(marker);
  if (snapKind === MEASUREMENT_SNAP_KIND.ENDPOINT || snapKind === MEASUREMENT_SNAP_KIND.MESH_VERTEX) {
    return (
      <rect
        x={x - 4.8}
        y={y - 4.8}
        width={9.6}
        height={9.6}
        fill="var(--ui-glass-surface, #ffffff)"
        fillOpacity={0.72}
        stroke={resolvedColor}
        strokeWidth={2.2}
      />
    );
  }
  if (snapKind === MEASUREMENT_SNAP_KIND.CENTER) {
    return (
      <g stroke={resolvedColor} strokeWidth={1.9} fill="none">
        <circle cx={x} cy={y} r={5.5} fill="var(--ui-glass-surface, #ffffff)" fillOpacity={0.55} />
        <line x1={x - 9} y1={y} x2={x + 9} y2={y} />
        <line x1={x} y1={y - 9} x2={x} y2={y + 9} />
      </g>
    );
  }
  if (snapKind === MEASUREMENT_SNAP_KIND.MIDPOINT) {
    return (
      <polygon
        points={`${x},${y - 6.2} ${x + 6.2},${y} ${x},${y + 6.2} ${x - 6.2},${y}`}
        fill="var(--ui-glass-surface, #ffffff)"
        fillOpacity={0.72}
        stroke={resolvedColor}
        strokeWidth={2.1}
      />
    );
  }
  if (snapKind === MEASUREMENT_SNAP_KIND.EDGE) {
    return (
      <g stroke={resolvedColor} strokeWidth={2.1} strokeLinecap="round">
        <line x1={x - 5.5} y1={y + 4.5} x2={x + 5.5} y2={y - 4.5} />
        <circle cx={x - 5.5} cy={y + 4.5} r={1.5} fill={resolvedColor} stroke="none" />
        <circle cx={x + 5.5} cy={y - 4.5} r={1.5} fill={resolvedColor} stroke="none" />
      </g>
    );
  }
  return (
    <circle
      cx={x}
      cy={y}
      r={4.5}
      fill={resolvedColor}
      fillOpacity={0.2}
      stroke={resolvedColor}
      strokeWidth={2}
    />
  );
}

function MeasurementSvgItem({ item }) {
  if (!item) {
    return null;
  }
  const stroke = item.isPreview
    ? COLOR_PREVIEW
    : item.active
      ? COLOR_ACTIVE
      : COLOR_DEFAULT;
  const arrowId = item.active ? MEASURE_ARROW_ACTIVE_ID : MEASURE_ARROW_ID;
  const dash = item.isPreview ? "5 4" : undefined;

  return (
    <g>
      {item.axisLine ? (
        <line
          x1={item.axisLine.ax}
          y1={item.axisLine.ay}
          x2={item.axisLine.bx}
          y2={item.axisLine.by}
          stroke={stroke}
          strokeOpacity={0.62}
          strokeWidth={1.4}
          strokeDasharray="6 3 2 3"
        />
      ) : null}

      {item.centerMarkers?.map((pt, index) => (
        <g key={`c-${index}`} stroke={stroke} strokeWidth={1.5} strokeOpacity={0.88}>
          <line x1={pt.x - 5} y1={pt.y} x2={pt.x + 5} y2={pt.y} />
          <line x1={pt.x} y1={pt.y - 5} x2={pt.x} y2={pt.y + 5} />
        </g>
      ))}

      {/* MISUMI meviy 风格：红(dx)/绿(dy)/蓝(dz) 正交轴向分量折线 */}
      {item.componentLines?.map((seg, index) => (
        <g key={`comp-${index}`}>
          <line
            x1={seg.ax}
            y1={seg.ay}
            x2={seg.bx}
            y2={seg.by}
            stroke={AXIS_COLORS[seg.axis] || stroke}
            strokeWidth={item.active ? 2.4 : 1.9}
            strokeOpacity={item.isPreview ? 0.78 : 0.94}
            strokeDasharray={item.isPreview ? "4 3" : undefined}
          />
          <circle cx={seg.bx} cy={seg.by} r={2.5} fill={AXIS_COLORS[seg.axis] || stroke} />
        </g>
      ))}

      {/* MISUMI meviy 风格：两相交平面绿色交线 + 两端绿色圆球 */}
      {item.intersectionLine ? (
        <g>
          <line
            x1={item.intersectionLine.ax}
            y1={item.intersectionLine.ay}
            x2={item.intersectionLine.bx}
            y2={item.intersectionLine.by}
            stroke={COLOR_SNAP}
            strokeWidth={item.active ? 3.2 : 2.6}
          />
          <circle cx={item.intersectionLine.ax} cy={item.intersectionLine.ay} r={4.5} fill={COLOR_SNAP} stroke="#ffffff" strokeWidth={1.3} />
          <circle cx={item.intersectionLine.bx} cy={item.intersectionLine.by} r={4.5} fill={COLOR_SNAP} stroke="#ffffff" strokeWidth={1.3} />
        </g>
      ) : null}

      {item.line ? (
        <>
          <line
            x1={item.line.ax}
            y1={item.line.ay}
            x2={item.line.bx}
            y2={item.line.by}
            stroke={stroke}
            strokeWidth={item.active ? 2.8 : 2.2}
            strokeDasharray={dash}
            markerStart={item.line.lengthPx >= 20 ? `url(#${arrowId})` : undefined}
            markerEnd={item.line.lengthPx >= 20 ? `url(#${arrowId})` : undefined}
          />
          <circle
            cx={item.line.ax}
            cy={item.line.ay}
            r={item.mode === "single" && item.kind === "length" ? 4.5 : 3.8}
            fill={item.mode === "single" && item.kind === "length" ? COLOR_SNAP : stroke}
            stroke="#ffffff"
            strokeWidth={1.2}
          />
          <circle
            cx={item.line.bx}
            cy={item.line.by}
            r={item.mode === "single" && item.kind === "length" ? 4.5 : 3.8}
            fill={item.mode === "single" && item.kind === "length" ? COLOR_SNAP : stroke}
            stroke="#ffffff"
            strokeWidth={1.2}
          />
        </>
      ) : null}

      {item.pointMarker ? (
        <circle
          cx={item.pointMarker.x}
          cy={item.pointMarker.y}
          r={4}
          fill={stroke}
          stroke="#ffffff"
          strokeWidth={1.2}
        />
      ) : null}

      {/* 风格 B 黑色疏朗虚线（6 4）折线引出 + 中点圆点锚点 */}
      {item.resolvedLeader ? (
        <g>
          <path
            d={`M ${item.resolvedLeader.ax} ${item.resolvedLeader.ay} L ${item.resolvedLeader.kx} ${item.resolvedLeader.ky} L ${item.resolvedLeader.bx} ${item.resolvedLeader.by}`}
            fill="none"
            stroke={COLOR_LEADER}
            strokeWidth={1.4}
            strokeDasharray={LEADER_DASH}
            strokeLinejoin="round"
            strokeLinecap="round"
            strokeOpacity={item.isPreview ? 0.65 : 0.88}
          />
          <circle
            cx={item.resolvedLeader.ax}
            cy={item.resolvedLeader.ay}
            r={3.1}
            fill="var(--ui-glass-surface, #ffffff)"
            stroke={COLOR_LEADER}
            strokeWidth={1.6}
          />
        </g>
      ) : null}
    </g>
  );
}

export default function MeasurementOverlay({
  overlay,
  interactive = true,
  onSelectMeasurement
}) {
  // 按测量条目 ID 保存相对中点的自定义拖拽偏移（旋转/缩放模型时随中点连动）
  const [dragOffsets, setDragOffsets] = useState(() => ({}));
  const [draggingId, setDraggingId] = useState("");
  const dragStateRef = useRef(null);
  const suppressClickIdRef = useRef("");

  const activeItemIdsKey = (overlay?.items || []).map((item) => item.id).join("|");
  useEffect(() => {
    const validIds = new Set(activeItemIdsKey ? activeItemIdsKey.split("|") : []);
    setDragOffsets((current) => {
      const keys = Object.keys(current);
      if (!keys.length) {
        return current;
      }
      let changed = false;
      const next = {};
      for (const key of keys) {
        if (validIds.has(key)) {
          next[key] = current[key];
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [activeItemIdsKey]);

  if (!overlay) {
    return null;
  }

  const rawItems = [
    ...(overlay.items || []),
    ...(overlay.previewItem ? [overlay.previewItem] : [])
  ];

  // 合并用户拖拽后的标签位置与实时折线路径
  const allItems = rawItems.map((item) => {
    if (!item.leaderAnchor || !item.label) {
      return { ...item, resolvedLabel: item.label, resolvedLeader: item.leader || null };
    }
    const offset = !item.isPreview ? dragOffsets[item.id] : null;
    if (!offset) {
      return { ...item, resolvedLabel: item.label, resolvedLeader: item.leader || null };
    }
    const padX = Math.min(48, overlay.width * 0.45);
    const padY = Math.min(20, overlay.height * 0.45);
    const lx = Math.min(Math.max(padX, item.leaderAnchor.x + offset.dx), overlay.width - padX);
    const ly = Math.min(Math.max(padY, item.leaderAnchor.y + offset.dy), overlay.height - padY);
    const resolvedLabel = { ...item.label, x: lx, y: ly };
    return {
      ...item,
      resolvedLabel,
      resolvedLeader: computeElbowLeaderPath(item.leaderAnchor, resolvedLabel)
    };
  });

  const handleCalloutPointerDown = (item, event) => {
    if (event.button !== 0 || item.isPreview || !item.leaderAnchor || !item.resolvedLabel) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dragStateRef.current = {
      itemId: item.id,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLabelX: item.resolvedLabel.x,
      startLabelY: item.resolvedLabel.y,
      anchorX: item.leaderAnchor.x,
      anchorY: item.leaderAnchor.y,
      moved: false
    };
    setDraggingId(item.id);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleCalloutPointerMove = (event) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const deltaX = event.clientX - drag.startClientX;
    const deltaY = event.clientY - drag.startClientY;
    if (!drag.moved && Math.hypot(deltaX, deltaY) > DRAG_THRESHOLD_PX) {
      drag.moved = true;
    }
    if (!drag.moved) {
      return;
    }
    const padX = Math.min(48, overlay.width * 0.45);
    const padY = Math.min(20, overlay.height * 0.45);
    const nextX = Math.min(Math.max(padX, drag.startLabelX + deltaX), overlay.width - padX);
    const nextY = Math.min(Math.max(padY, drag.startLabelY + deltaY), overlay.height - padY);
    setDragOffsets((current) => ({
      ...current,
      [drag.itemId]: {
        dx: nextX - drag.anchorX,
        dy: nextY - drag.anchorY
      }
    }));
  };

  const handleCalloutPointerEnd = (event) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    if (drag.moved) {
      suppressClickIdRef.current = drag.itemId;
    }
    dragStateRef.current = null;
    setDraggingId("");
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const handleCalloutDoubleClick = (item, event) => {
    if (item.isPreview || !item.leaderAnchor) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDragOffsets((current) => {
      if (!current[item.id]) {
        return current;
      }
      const next = { ...current };
      delete next[item.id];
      return next;
    });
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none">
      <svg
        className="h-full w-full"
        viewBox={`0 0 ${overlay.width} ${overlay.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <marker
            id={MEASURE_ARROW_ID}
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M0 1.5L10 5L0 8.5Z" fill={COLOR_DEFAULT} />
          </marker>
          <marker
            id={MEASURE_ARROW_ACTIVE_ID}
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M0 1.5L10 5L0 8.5Z" fill={COLOR_ACTIVE} />
          </marker>
        </defs>

        {allItems.map((item) => (
          <MeasurementSvgItem key={item.id} item={item} />
        ))}

        {/* 测量模式下标记零件基准原点 (0,0,0) */}
        {overlay.originMarker ? (
          <g>
            <circle
              cx={overlay.originMarker.x}
              cy={overlay.originMarker.y}
              r={4.5}
              fill={COLOR_SNAP}
              fillOpacity={0.9}
              stroke="#ffffff"
              strokeWidth={1.4}
            />
          </g>
        ) : null}

        <SnapGlyph marker={overlay.pendingMarker} color={COLOR_ACTIVE} />
        <SnapGlyph marker={overlay.hoverMarker} />
      </svg>

      {/* 红/绿/蓝正交分量小标签（仅当前选中或预览测量且线段足够长时展示，避免拥挤） */}
      {allItems.map((item) => (
        (item.active || item.isPreview)
          ? (item.componentLines || []).map((seg, idx) => (
            seg.lengthPx >= 28 ? (
              <span
                key={`clbl-${item.id}-${idx}`}
                style={{
                  left: `${seg.labelX}px`,
                  top: `${seg.labelY}px`,
                  transform: "translate(-50%, -50%)",
                  color: AXIS_COLORS[seg.axis] || COLOR_DEFAULT
                }}
                className="pointer-events-none absolute whitespace-nowrap rounded-[4px] border border-[var(--ui-float-border)]/70 bg-[var(--ui-glass-surface)]/92 px-1 py-0.5 font-mono text-[10px] font-semibold leading-none shadow-xs"
              >
                {seg.text}
              </span>
            ) : null
          ))
          : null
      ))}

      {/* 尺寸标签（有折线引出时采用风格 B 精密白底色条牌并支持拖拽；其余沿用轻量胶囊） */}
      {allItems.map((item) => {
        const label = item.resolvedLabel;
        if (!label?.text) {
          return null;
        }
        const isLeaderCallout = Boolean(item.leaderAnchor);
        const draggable = interactive && isLeaderCallout && !item.isPreview;
        const clickable = interactive && !item.isPreview && !item.id.startsWith("__pending__:") && typeof onSelectMeasurement === "function";
        const isDragging = draggingId === item.id;

        if (isLeaderCallout) {
          const parts = splitOverlayLabelParts(label.text);
          const stripeClass = item.isPreview
            ? "bg-sky-400"
            : item.active
              ? "bg-orange-500"
              : "bg-sky-500";
          const prefixClass = item.isPreview
            ? "text-sky-600 dark:text-sky-400"
            : item.active
              ? "text-orange-600 dark:text-orange-400"
              : "text-sky-600 dark:text-sky-400";

          return (
            <button
              key={`lbl-${item.id}`}
              type="button"
              disabled={!draggable && !clickable}
              tabIndex={draggable || clickable ? 0 : -1}
              title={draggable ? "按住拖拽位置 · 双击复位自动避让" : undefined}
              onPointerDown={(event) => {
                if (draggable) {
                  handleCalloutPointerDown(item, event);
                }
              }}
              onPointerMove={handleCalloutPointerMove}
              onPointerUp={handleCalloutPointerEnd}
              onPointerCancel={handleCalloutPointerEnd}
              onDoubleClick={(event) => {
                if (draggable) {
                  handleCalloutDoubleClick(item, event);
                }
              }}
              onClick={(event) => {
                if (suppressClickIdRef.current === item.id) {
                  suppressClickIdRef.current = "";
                  event.stopPropagation();
                  return;
                }
                if (!clickable) {
                  return;
                }
                event.stopPropagation();
                onSelectMeasurement?.(item.id);
              }}
              style={{
                left: `${label.x}px`,
                top: `${label.y}px`,
                transform: "translate(-50%, -50%)"
              }}
              className={`absolute inline-flex touch-none items-center overflow-hidden whitespace-nowrap rounded-[5px] border border-[var(--ui-float-border)] bg-[var(--ui-glass-surface)]/96 text-foreground shadow-sm transition-shadow ${
                item.isPreview
                  ? "pointer-events-none opacity-92"
                  : draggable
                    ? `pointer-events-auto ${isDragging ? "cursor-grabbing ring-2 ring-orange-400/70 shadow-md" : "cursor-grab hover:border-orange-500/70 hover:shadow-md"}`
                    : clickable
                      ? "pointer-events-auto cursor-pointer hover:border-orange-500/70"
                      : "pointer-events-none"
              }`}
            >
              <span className={`w-[3px] self-stretch shrink-0 ${stripeClass}`} aria-hidden="true" />
              <span className="inline-flex items-baseline gap-1 px-2 py-0.5">
                {parts.approx ? (
                  <span className="font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400">≈</span>
                ) : null}
                {parts.prefix ? (
                  <span className={`font-mono text-[11px] font-bold ${prefixClass}`}>{parts.prefix}</span>
                ) : null}
                <span className="font-mono text-[12px] font-semibold leading-tight tabular-nums text-foreground">
                  {parts.number}
                </span>
                {parts.unit ? (
                  <span className="font-mono text-[10px] font-medium text-muted-foreground">
                    {parts.unit}
                  </span>
                ) : null}
              </span>
            </button>
          );
        }

        return (
          <button
            key={`lbl-${item.id}`}
            type="button"
            disabled={!clickable}
            tabIndex={clickable ? 0 : -1}
            onClick={(event) => {
              if (!clickable) {
                return;
              }
              event.stopPropagation();
              onSelectMeasurement?.(item.id);
            }}
            style={{
              left: `${label.x}px`,
              top: `${label.y}px`,
              transform: "translate(-50%, -50%)"
            }}
            className={`absolute whitespace-nowrap rounded-[5px] px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-tight shadow-sm transition ${
              item.isPreview
                ? "pointer-events-none border border-sky-400/70 bg-[var(--ui-glass-surface)]/92 text-sky-600 dark:text-sky-300"
                : item.active
                  ? `${clickable ? "pointer-events-auto cursor-pointer" : "pointer-events-none"} border border-orange-500 bg-orange-500 text-white`
                  : clickable
                    ? "pointer-events-auto cursor-pointer border border-sky-500/60 bg-[var(--ui-glass-surface)]/95 text-foreground hover:border-orange-500 hover:bg-orange-500/10"
                    : "pointer-events-none border border-sky-500/60 bg-[var(--ui-glass-surface)]/95 text-foreground"
            }`}
          >
            {label.text}
          </button>
        );
      })}

      {/* 光标捕捉徽章（方案 2 · 风格 B 磨砂色条微牌：左侧 3px 语义色条 + 几何图标 + 细分类型） */}
      {overlay.hoverMarker?.badgeText ? (() => {
        const snapColor = getSnapSemanticColor(overlay.hoverMarker);
        const badgeLeft = Math.min(Math.max(8, overlay.hoverMarker.x + 14), Math.max(8, overlay.width - 96));
        const badgeTop = Math.max(8, overlay.hoverMarker.y - 24);
        return (
          <div
            style={{
              left: `${badgeLeft}px`,
              top: `${badgeTop}px`
            }}
            className="pointer-events-none absolute inline-flex items-center overflow-hidden whitespace-nowrap rounded-[4px] border border-[var(--ui-float-border)] bg-[var(--ui-glass-surface)]/96 text-[10.5px] font-medium leading-none text-foreground shadow-sm"
          >
            <span
              className="w-[3px] self-stretch shrink-0"
              style={{ backgroundColor: snapColor }}
              aria-hidden="true"
            />
            <span className="inline-flex items-center gap-1 px-1.5 py-1">
              <span style={{ color: snapColor }}>
                <SnapMiniIcon marker={overlay.hoverMarker} />
              </span>
              <span>{overlay.hoverMarker.badgeText}</span>
            </span>
          </div>
        );
      })() : null}
    </div>
  );
}
