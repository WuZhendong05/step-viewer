import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  GripHorizontal,
  Ruler,
  X
} from "lucide-react";
import {
  MEASUREMENT_DISTANCE_MODE,
  MEASUREMENT_FRAME,
  MEASUREMENT_PRECISION,
  MEASUREMENT_UNIT,
  formatMeasurementMetric
} from "cadjs/lib/viewer/measurementMath";
import { SNAP_KIND_LABELS } from "../viewer/measurementSnap";
import { Button } from "../ui/button";

const AXIS_META = Object.freeze({
  dx: { label: "ΔX", shortLabel: "X", text: "text-red-600 dark:text-red-400" },
  x: { label: "X", shortLabel: "X", text: "text-red-600 dark:text-red-400" },
  dy: { label: "ΔY", shortLabel: "Y", text: "text-green-600 dark:text-green-400" },
  y: { label: "Y", shortLabel: "Y", text: "text-green-600 dark:text-green-400" },
  dz: { label: "ΔZ", shortLabel: "Z", text: "text-blue-600 dark:text-blue-400" },
  z: { label: "Z", shortLabel: "Z", text: "text-blue-600 dark:text-blue-400" }
});

const DISTANCE_MODE_OPTIONS = Object.freeze([
  { id: MEASUREMENT_DISTANCE_MODE.MIN, label: "最小", fullLabel: "最小距离" },
  { id: MEASUREMENT_DISTANCE_MODE.CENTER, label: "中心", fullLabel: "中心距" },
  { id: MEASUREMENT_DISTANCE_MODE.MAX, label: "最大", fullLabel: "最大距离" }
]);

function formatTargetDisplay(target) {
  if (!target) {
    return null;
  }
  const tag = String(target.entityTag || "").trim();
  const snapLabel = SNAP_KIND_LABELS[target.snapKind] || target.label || "";
  if (target.kind === "point") {
    return {
      primary: tag || snapLabel || "特征点",
      secondary: tag && snapLabel ? snapLabel : "点"
    };
  }
  return {
    primary: tag || target.label || (target.kind === "face" ? "face" : "edge"),
    secondary: target.label && target.label !== tag ? target.label : (target.kind === "face" ? "面" : "边")
  };
}

function splitMetricParts(item, formattedText) {
  const text = String(formattedText || "").trim();
  if (!text || item?.valueType === "point") {
    return { approx: false, prefix: "", number: text, unit: "", isPoint: item?.valueType === "point" };
  }
  let rest = text;
  let approx = false;
  if (rest.startsWith("≈")) {
    approx = true;
    rest = rest.slice(1).trim();
  }
  const match = rest.match(/^(SØ|SR|Ø|R)?\s*(-?\d+(?:\.\d+)?)\s*(mm²|in²|mm|in|°)?$/);
  if (!match) {
    return { approx, prefix: "", number: rest, unit: "", isPoint: false };
  }
  return {
    approx,
    prefix: match[1] || "",
    number: match[2] || rest,
    unit: match[3] || "",
    isPoint: false
  };
}

function GeometryGlyph({ target, className = "size-3 shrink-0 text-muted-foreground" }) {
  const geom = String(target?.geomType || target?.kind || "").toLowerCase();
  if (geom === "cylinder" || geom === "cone") {
    return (
      <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <ellipse cx="8" cy="4" rx="4.8" ry="2" />
        <path d="M3.2 4v8c0 1.1 2.15 2 4.8 2s4.8-.9 4.8-2V4" />
      </svg>
    );
  }
  if (geom === "sphere" || geom === "torus" || geom === "circle") {
    return (
      <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <circle cx="8" cy="8" r="5" />
        <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (geom === "plane" || geom === "face" || geom === "surface") {
    return (
      <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <polygon points="2.5,5.2 10.6,2.6 13.5,10.8 5.4,13.4" />
      </svg>
    );
  }
  if (geom === "line" || geom === "edge" || geom === "curve") {
    return (
      <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <line x1="3.2" y1="12.8" x2="12.8" y2="3.2" />
        <circle cx="3.2" cy="12.8" r="1.4" fill="currentColor" stroke="none" />
        <circle cx="12.8" cy="3.2" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="8" r="2.6" />
      <line x1="8" y1="2.2" x2="8" y2="4.2" />
      <line x1="8" y1="11.8" x2="8" y2="13.8" />
      <line x1="2.2" y1="8" x2="4.2" y2="8" />
      <line x1="11.8" y1="8" x2="13.8" y2="8" />
    </svg>
  );
}

export default function MeasurementPanel({
  open = false,
  measurement = null,
  pendingMeasurement = null,
  unit = MEASUREMENT_UNIT.MM,
  decimals = 2,
  distanceMode = MEASUREMENT_DISTANCE_MODE.MIN,
  showComponentLines = true,
  coordinateFrame = MEASUREMENT_FRAME.WORLD,
  alignmentAvailable = false,
  onDistanceModeChange,
  onShowComponentLinesChange,
  onCoordinateFrameChange,
  onClearMeasurement,
  onClose
}) {
  const [copiedKey, setCopiedKey] = useState("");
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [position, setPosition] = useState(null);
  const [dragging, setDragging] = useState(false);
  const panelRef = useRef(null);
  const dragStateRef = useRef(null);
  const copyTimerRef = useRef(0);

  useEffect(() => () => {
    window.clearTimeout(copyTimerRef.current);
  }, []);

  const activeRecord = pendingMeasurement || measurement || null;

  // 窗口缩放或卡片展开/切换内容导致尺寸变化时，把拖动后的弹窗约束在父容器可视范围内
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const clampPosition = () => {
      if (dragStateRef.current) {
        return;
      }
      const panel = panelRef.current;
      const parent = panel?.offsetParent;
      if (!panel || !parent) {
        return;
      }
      const maxX = Math.max(8, parent.clientWidth - panel.offsetWidth - 8);
      const maxY = Math.max(8, parent.clientHeight - panel.offsetHeight - 8);
      setPosition((current) => {
        if (!current) {
          return null;
        }
        const nextX = Math.min(Math.max(8, current.x), maxX);
        const nextY = Math.min(Math.max(8, current.y), maxY);
        if (nextX === current.x && nextY === current.y) {
          return current;
        }
        return { x: nextX, y: nextY };
      });
    };
    const rafId = window.requestAnimationFrame(clampPosition);
    window.addEventListener("resize", clampPosition);

    let observer = null;
    if (typeof ResizeObserver !== "undefined" && panelRef.current) {
      observer = new ResizeObserver(clampPosition);
      observer.observe(panelRef.current);
      if (panelRef.current.offsetParent) {
        observer.observe(panelRef.current.offsetParent);
      }
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", clampPosition);
      observer?.disconnect();
    };
  }, [open, activeRecord, detailsExpanded]);

  const activeDistanceMode = pendingMeasurement
    ? distanceMode
    : (activeRecord?.distanceMode || distanceMode);

  const { axisMetrics, detailMetrics, inlineDepthMetric } = useMemo(() => {
    if (!activeRecord) {
      return { axisMetrics: [], detailMetrics: [], inlineDepthMetric: null };
    }
    const primaryKey = activeRecord.primary?.key;
    const filtered = (activeRecord.metrics || []).filter((item) => item.key !== primaryKey);
    const axis = [];
    const detail = [];
    let depthMetric = null;
    for (const item of filtered) {
      if (AXIS_META[item.key]) {
        axis.push(item);
      } else if (activeRecord.kind === "diameter" && item.key === "axialLength" && !depthMetric) {
        depthMetric = item;
      } else {
        detail.push(item);
      }
    }
    return { axisMetrics: axis, detailMetrics: detail, inlineDepthMetric: depthMetric };
  }, [activeRecord]);

  if (!open) {
    return null;
  }

  const selectedTargets = activeRecord?.targets || [];
  const primaryText = activeRecord
    ? formatMeasurementMetric(activeRecord.primary, { unit, decimals })
    : "";
  const primaryParts = activeRecord
    ? splitMetricParts(activeRecord.primary, primaryText)
    : null;
  const hasSelection = Boolean(activeRecord);
  const frameLabel = coordinateFrame === MEASUREMENT_FRAME.ALIGNED && alignmentAvailable ? "摆正系" : "世界系";
  const showDetailRows = detailsExpanded || detailMetrics.length <= 1;

  const handleCopy = (key, text) => {
    if (!text) {
      return;
    }
    navigator.clipboard?.writeText?.(text).catch(() => {});
    setCopiedKey(key);
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? "" : current));
    }, 1250);
  };

  const handleDragStart = (event) => {
    if (event.button !== 0 || event.target?.closest?.("button")) {
      return;
    }
    const panel = panelRef.current;
    const parent = panel?.offsetParent;
    if (!panel || !parent) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const panelRect = panel.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    const startLeft = panelRect.left - parentRect.left;
    const startTop = panelRect.top - parentRect.top;
    dragStateRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLeft,
      startTop,
      parentWidth: parent.clientWidth,
      parentHeight: parent.clientHeight,
      panelWidth: panel.offsetWidth,
      panelHeight: panel.offsetHeight
    };
    setPosition({ x: startLeft, y: startTop });
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleDragMove = (event) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - drag.startClientX;
    const dy = event.clientY - drag.startClientY;
    const maxX = Math.max(8, drag.parentWidth - drag.panelWidth - 8);
    const maxY = Math.max(8, drag.parentHeight - drag.panelHeight - 8);
    setPosition({
      x: Math.min(Math.max(8, drag.startLeft + dx), maxX),
      y: Math.min(Math.max(8, drag.startTop + dy), maxY)
    });
  };

  const handleDragEnd = (event) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragStateRef.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const handleHeaderDoubleClick = (event) => {
    if (event.target?.closest?.("button")) {
      return;
    }
    setPosition(null);
  };

  // 顶栏已全局隐藏，右上角 ViewCube 上移至 top: 40px；
  // 测量面板默认落在 top: 200px，留出呼吸间距避免遮挡 ViewCube 底部箭头。
  const panelStyle = position
    ? { left: `${position.x}px`, top: `${position.y}px` }
    : { right: "16px", top: "200px" };

  const primaryLabel = activeRecord?.primary?.label || activeRecord?.title || "";
  const primaryFullTitle = activeRecord?.title && activeRecord?.primary?.label && activeRecord.title !== activeRecord.primary.label
    ? `${activeRecord.title} · ${activeRecord.primary.label}`
    : primaryLabel;

  const targetA = selectedTargets[0] ? formatTargetDisplay(selectedTargets[0]) : null;
  const targetB = selectedTargets[1] ? formatTargetDisplay(selectedTargets[1]) : null;
  const inlineDepthText = inlineDepthMetric
    ? formatMeasurementMetric(inlineDepthMetric, { unit, decimals })
    : "";
  const inlineDepthRatio = inlineDepthMetric &&
    Number.isFinite(Number(inlineDepthMetric.value)) &&
    Number(inlineDepthMetric.value) > 0 &&
    Number.isFinite(Number(activeRecord?.primary?.value)) &&
    Number(activeRecord.primary.value) > 0
    ? `L/D ${(Number(inlineDepthMetric.value) / Number(activeRecord.primary.value)).toFixed(1)}`
    : "";

  return (
    <div
      ref={panelRef}
      style={panelStyle}
      className="cad-glass-surface pointer-events-auto absolute z-30 flex max-h-[min(480px,calc(100%-13.75rem))] w-[244px] flex-col overflow-hidden rounded-md border border-[var(--ui-float-border)] text-xs text-sidebar-foreground shadow-[var(--ui-shadow-float)] select-none"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {/* 1. 可拖动紧凑标题栏（双击复位） */}
      <div
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        onDoubleClick={handleHeaderDoubleClick}
        title="拖动移动位置，双击复位"
        className={`flex touch-none items-center justify-between border-b border-sidebar-border/80 bg-[var(--ui-chrome-surface)] px-2.5 py-1.5 ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <div className="flex items-center gap-1.5">
          <GripHorizontal className="size-3.5 text-muted-foreground/70" />
          <span className="text-[12px] font-semibold tracking-[0.01em] text-foreground">测量</span>
          <span className="rounded-sm border border-sidebar-border/70 bg-background/70 px-1 py-0.5 font-mono text-[9.5px] font-medium uppercase leading-none text-muted-foreground">
            {unit}
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={!hasSelection}
            className="size-6 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-35"
            onClick={onClearMeasurement}
            title="清除拾取"
            aria-label="清除拾取"
          >
            <Eraser className="size-3" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-6 text-muted-foreground hover:text-foreground"
            onClick={onClose}
            title="关闭 (Esc)"
            aria-label="关闭"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 2. 主体内容区 */}
      <div className="flex-1 overflow-y-auto">
        {activeRecord ? (
          <div className="space-y-1.5 p-2">
            {/* 融合式主读数 + 对象关系卡 */}
            <div className="relative overflow-hidden rounded-sm border border-sidebar-border/80 bg-gradient-to-b from-slate-50/95 to-slate-100/50 px-2.5 py-2 dark:from-white/[0.045] dark:to-white/[0.02]">
              <span className="absolute inset-y-0 left-0 w-[3px] bg-primary" aria-hidden="true" />

              {/* 顶部内联测量对象条（A ↔ B 或 A + 选第2项） */}
              {selectedTargets.length > 0 ? (
                <div className="border-b border-sidebar-border/65 pb-1.5 pl-1">
                  {targetA && targetB ? (
                    <div
                      className="flex items-center gap-1 text-[11px]"
                      title={`${targetA.primary} (${targetA.secondary}) ↔ ${targetB.primary} (${targetB.secondary})`}
                    >
                      <span className="inline-flex min-w-0 flex-1 items-center gap-1">
                        <span className="flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-sky-500/15 font-mono text-[9.5px] font-bold text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                          A
                        </span>
                        <GeometryGlyph target={selectedTargets[0]} className="size-3 shrink-0 text-muted-foreground/80" />
                        <span className="truncate font-mono font-medium text-foreground">
                          {targetA.primary}
                        </span>
                      </span>
                      {activeRecord.sameHole ? (
                        <span className="shrink-0 font-mono text-[11px] font-semibold text-muted-foreground/65" aria-hidden="true">
                          +
                        </span>
                      ) : (
                        <ArrowLeftRight className="size-3 shrink-0 text-muted-foreground/55" aria-hidden="true" />
                      )}
                      <span className="inline-flex min-w-0 flex-1 items-center gap-1">
                        <span className="flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-orange-500/15 font-mono text-[9.5px] font-bold text-orange-600 dark:bg-orange-500/20 dark:text-orange-300">
                          B
                        </span>
                        <GeometryGlyph target={selectedTargets[1]} className="size-3 shrink-0 text-muted-foreground/80" />
                        <span className="truncate font-mono font-medium text-foreground">
                          {targetB.primary}
                        </span>
                      </span>
                    </div>
                  ) : targetA ? (
                    <div className="flex items-center justify-between gap-1.5 text-[11px]">
                      <span
                        className="inline-flex min-w-0 items-center gap-1"
                        title={`${targetA.primary}${targetA.secondary ? ` · ${targetA.secondary}` : ""}`}
                      >
                        <span className="flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-sky-500/15 font-mono text-[9.5px] font-bold text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                          A
                        </span>
                        <GeometryGlyph target={selectedTargets[0]} className="size-3 shrink-0 text-muted-foreground/80" />
                        <span className="truncate font-mono font-medium text-foreground">
                          {targetA.primary}
                        </span>
                        {targetA.secondary ? (
                          <span className="truncate text-[10px] text-muted-foreground">
                            {targetA.secondary}
                          </span>
                        ) : null}
                      </span>
                      {pendingMeasurement ? (
                        <span className="shrink-0 rounded-sm border border-dashed border-sky-500/60 bg-sky-500/[0.06] px-1.5 py-0.5 text-[10px] font-medium leading-none text-sky-700 dark:bg-sky-400/[0.08] dark:text-sky-300">
                          + 选第2项
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 主读数（点击数值直接复制） + 右侧指标名称 */}
              <div className="mt-1.5 flex items-center justify-between gap-1.5 pl-1">
                <button
                  type="button"
                  onClick={() => handleCopy("hero-primary", primaryText)}
                  className={`group -mx-1 flex min-w-0 items-baseline rounded-sm px-1 py-0.5 text-left transition-colors ${
                    copiedKey === "hero-primary"
                      ? "bg-emerald-500/12"
                      : "hover:bg-slate-200/55 dark:hover:bg-white/[0.06]"
                  }`}
                  title={copiedKey === "hero-primary" ? "已复制主读数" : `点击复制 ${primaryText}`}
                >
                  {primaryParts?.isPoint ? (
                    <span className="truncate font-mono text-[13px] font-semibold tracking-tight tabular-nums text-foreground">
                      {primaryParts.number}
                    </span>
                  ) : (
                    <>
                      {primaryParts?.approx ? (
                        <span className="mr-0.5 font-mono text-[15px] font-medium text-amber-600 dark:text-amber-400">≈</span>
                      ) : null}
                      {primaryParts?.prefix ? (
                        <span className="mr-0.5 font-mono text-[16px] font-medium text-primary">
                          {primaryParts.prefix}
                        </span>
                      ) : null}
                      <span className="font-mono text-[22px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-foreground">
                        {primaryParts?.number}
                      </span>
                      {primaryParts?.unit ? (
                        <span
                          className={`font-mono font-medium text-muted-foreground ${
                            primaryParts.unit === "°" ? "ml-0.5 text-sm" : "ml-1 text-[11px]"
                          }`}
                        >
                          {primaryParts.unit}
                        </span>
                      ) : null}
                    </>
                  )}
                  <span className="ml-1 inline-flex shrink-0 self-center">
                    {copiedKey === "hero-primary" ? (
                      <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="size-2.5 text-muted-foreground/50 transition-colors group-hover:text-foreground" />
                    )}
                  </span>
                </button>

                <div className="flex shrink-0 items-center gap-1" title={primaryFullTitle}>
                  {activeRecord.sameHole ? (
                    <span className="rounded-sm bg-primary/12 px-1 py-0.5 text-[9.5px] font-medium leading-none text-primary">
                      同孔
                    </span>
                  ) : null}
                  {activeRecord.precision === MEASUREMENT_PRECISION.APPROXIMATE ? (
                    <span className="rounded-sm border border-amber-500/30 bg-amber-500/12 px-1 py-0.5 text-[9.5px] font-medium leading-none text-amber-700 dark:text-amber-300">
                      近似
                    </span>
                  ) : null}
                  <span className="max-w-[74px] truncate text-[10.5px] font-medium text-muted-foreground">
                    {primaryLabel}
                  </span>
                </div>
              </div>

              {/* 单孔 / 同孔直接透出孔深与深径比（点击复制） */}
              {inlineDepthMetric && inlineDepthText ? (
                <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-sidebar-border/65 pt-1.5 pl-1">
                  <span className="text-[11px] text-muted-foreground">孔深</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(`${activeRecord.id || "pending"}-inline-depth`, inlineDepthText)}
                    className={`-mr-1 inline-flex items-center gap-1.5 rounded-sm px-1 py-0.5 transition-colors ${
                      copiedKey === `${activeRecord.id || "pending"}-inline-depth`
                        ? "bg-emerald-500/12"
                        : "hover:bg-slate-200/55 dark:hover:bg-white/[0.06]"
                    }`}
                    title={`点击复制孔深：${inlineDepthText}`}
                  >
                    <span
                      className={`font-mono text-[12px] font-semibold tabular-nums ${
                        copiedKey === `${activeRecord.id || "pending"}-inline-depth`
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-foreground"
                      }`}
                    >
                      {copiedKey === `${activeRecord.id || "pending"}-inline-depth` ? "已复制" : inlineDepthText}
                    </span>
                    {inlineDepthRatio ? (
                      <span className="rounded-sm bg-primary/12 px-1 py-0.5 font-mono text-[9.5px] font-medium leading-none text-primary">
                        {inlineDepthRatio}
                      </span>
                    ) : null}
                  </button>
                </div>
              ) : null}

              {/* 距离模式三段切换（仅圆柱/球/圆等支持时显示） */}
              {activeRecord.supportsDistanceMode ? (
                <div className="mt-1.5 pl-1">
                  <div className="grid grid-cols-3 gap-0.5 rounded-sm border border-sidebar-border/70 bg-slate-200/55 p-0.5 dark:bg-black/25">
                    {DISTANCE_MODE_OPTIONS.map((option) => {
                      const active = activeDistanceMode === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => onDistanceModeChange?.(option.id)}
                          title={option.fullLabel}
                          className={`rounded-sm py-0.5 text-center text-[10.5px] font-medium transition-colors ${
                            active
                              ? "bg-primary text-primary-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>

            {/* 轴向正交分量单行三列微条（ΔX / ΔY / ΔZ） */}
            {axisMetrics.length > 0 ? (
              <div className="grid grid-cols-3 divide-x divide-sidebar-border/65 overflow-hidden rounded-sm border border-sidebar-border/75 bg-slate-50/75 dark:bg-white/[0.03]">
                {axisMetrics.map((item) => {
                  const meta = AXIS_META[item.key];
                  const fullText = formatMeasurementMetric(item, { unit, decimals });
                  const parts = splitMetricParts(item, fullText);
                  const copyId = `${activeRecord.id || "pending"}-${item.key}`;
                  const isCopied = copiedKey === copyId;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleCopy(copyId, fullText)}
                      className={`flex min-w-0 items-center justify-center gap-1 px-1 py-1.5 transition-colors ${
                        isCopied
                          ? "bg-emerald-500/12"
                          : "hover:bg-slate-100/80 dark:hover:bg-white/[0.06]"
                      }`}
                      title={`点击复制 ${meta.label}：${fullText} (${frameLabel})`}
                    >
                      <span className={`shrink-0 font-mono text-[10px] font-bold ${meta.text}`}>
                        {meta.shortLabel}
                      </span>
                      <span
                        className={`truncate font-mono text-[11.5px] font-semibold tabular-nums ${
                          isCopied ? "text-emerald-600 dark:text-emerald-400" : "text-foreground"
                        }`}
                      >
                        {isCopied ? "✓" : `${parts.approx ? "≈" : ""}${parts.number}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* 详细参数（多项时默认折叠，单项直接展示；整行点击即可复制） */}
            {detailMetrics.length > 0 ? (
              <div className="overflow-hidden rounded-sm border border-sidebar-border/75 bg-slate-50/50 dark:bg-white/[0.02]">
                {detailMetrics.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setDetailsExpanded((prev) => !prev)}
                    className="flex w-full items-center justify-between px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/45 hover:text-foreground dark:hover:bg-white/[0.04]"
                  >
                    <span>详细参数 ({detailMetrics.length})</span>
                    <span className="inline-flex items-center gap-1 text-[10.5px]">
                      <span>{showDetailRows ? "收起" : "展开"}</span>
                      <ChevronDown
                        className={`size-3 transition-transform ${showDetailRows ? "rotate-180" : ""}`}
                      />
                    </span>
                  </button>
                ) : null}

                {showDetailRows ? (
                  <div
                    className={`divide-y divide-sidebar-border/55 ${
                      detailMetrics.length > 1 ? "border-t border-sidebar-border/65" : ""
                    }`}
                  >
                    {detailMetrics.map((item) => {
                      const text = formatMeasurementMetric(item, { unit, decimals });
                      const copyId = `${activeRecord.id || "pending"}-${item.key}`;
                      const isCopied = copiedKey === copyId;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => handleCopy(copyId, text)}
                          className={`flex w-full items-center justify-between gap-2 px-2 py-1 text-left transition-colors ${
                            isCopied
                              ? "bg-emerald-500/10"
                              : "hover:bg-sidebar-accent/55 dark:hover:bg-white/[0.045]"
                          }`}
                          title={`点击复制 ${item.label}：${text}`}
                        >
                          <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                            <span className="truncate">{item.label}</span>
                            {item.precision === MEASUREMENT_PRECISION.APPROXIMATE ? (
                              <span className="shrink-0 rounded-sm bg-amber-500/12 px-1 py-0.5 text-[9px] font-medium leading-none text-amber-700 dark:text-amber-300">
                                近似
                              </span>
                            ) : null}
                          </span>
                          <span
                            className={`shrink-0 font-mono text-[11.5px] font-medium tabular-nums ${
                              isCopied ? "text-emerald-600 dark:text-emerald-400" : "text-foreground"
                            }`}
                          >
                            {isCopied ? "已复制" : text}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          /* 精简空状态：去除长说明，仅保留单行点选提示 */
          <div className="flex items-center justify-center gap-2 px-3 py-2.5 text-center">
            <Ruler className="size-3.5 shrink-0 text-primary" strokeWidth={1.9} />
            <span className="text-[12px] font-medium text-muted-foreground">
              点击模型表面、边线或特征点
            </span>
          </div>
        )}
      </div>

      {/* 3. 精简底部工具控制栏（有选中对象时显示） */}
      {hasSelection ? (
        <div className="flex items-center justify-between gap-1.5 border-t border-sidebar-border/80 bg-[var(--ui-chrome-surface)] px-2.5 py-1 text-[10.5px]">
          <button
            type="button"
            onClick={() => onShowComponentLinesChange?.(!showComponentLines)}
            className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-medium transition-colors ${
              showComponentLines
                ? "border-sidebar-border bg-[var(--ui-glass-surface)] text-foreground shadow-2xs"
                : "border-transparent text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground"
            }`}
            title="显示/隐藏 3D 红绿蓝分量线"
          >
            <span className="inline-flex items-center gap-0.5" aria-hidden="true">
              <span className="size-1.5 rounded-full bg-red-600 dark:bg-red-500" />
              <span className="size-1.5 rounded-full bg-green-600 dark:bg-green-500" />
              <span className="size-1.5 rounded-full bg-blue-600 dark:bg-blue-500" />
            </span>
            <span>分量线</span>
          </button>

          {alignmentAvailable ? (
            <button
              type="button"
              onClick={() => onCoordinateFrameChange?.(
                coordinateFrame === MEASUREMENT_FRAME.ALIGNED
                  ? MEASUREMENT_FRAME.WORLD
                  : MEASUREMENT_FRAME.ALIGNED
              )}
              className="rounded-sm border border-sidebar-border/75 bg-[var(--ui-glass-surface)] px-1.5 py-0.5 font-medium text-foreground transition-colors hover:border-primary/50"
              title="切换 ΔX/ΔY/ΔZ 参考坐标系"
            >
              {coordinateFrame === MEASUREMENT_FRAME.ALIGNED ? "摆正系" : "世界系"}
            </button>
          ) : (
            <span className="font-mono text-[10px] text-muted-foreground/75">
              Esc 退出
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
