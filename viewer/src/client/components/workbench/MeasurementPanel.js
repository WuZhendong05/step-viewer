import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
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
  dx: { label: "ΔX", dot: "bg-red-600 dark:bg-red-500", bar: "bg-red-600/85 dark:bg-red-500/85", text: "text-red-600 dark:text-red-400" },
  x: { label: "X", dot: "bg-red-600 dark:bg-red-500", bar: "bg-red-600/85 dark:bg-red-500/85", text: "text-red-600 dark:text-red-400" },
  dy: { label: "ΔY", dot: "bg-green-600 dark:bg-green-500", bar: "bg-green-600/85 dark:bg-green-500/85", text: "text-green-600 dark:text-green-400" },
  y: { label: "Y", dot: "bg-green-600 dark:bg-green-500", bar: "bg-green-600/85 dark:bg-green-500/85", text: "text-green-600 dark:text-green-400" },
  dz: { label: "ΔZ", dot: "bg-blue-600 dark:bg-blue-500", bar: "bg-blue-600/85 dark:bg-blue-500/85", text: "text-blue-600 dark:text-blue-400" },
  z: { label: "Z", dot: "bg-blue-600 dark:bg-blue-500", bar: "bg-blue-600/85 dark:bg-blue-500/85", text: "text-blue-600 dark:text-blue-400" }
});

const DISTANCE_MODE_OPTIONS = Object.freeze([
  { id: MEASUREMENT_DISTANCE_MODE.MIN, label: "最小距离" },
  { id: MEASUREMENT_DISTANCE_MODE.CENTER, label: "中心距" },
  { id: MEASUREMENT_DISTANCE_MODE.MAX, label: "最大距离" }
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

function GeometryGlyph({ target }) {
  const geom = String(target?.geomType || target?.kind || "").toLowerCase();
  if (geom === "cylinder" || geom === "cone") {
    return (
      <svg className="size-3.5 shrink-0 text-muted-foreground" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <ellipse cx="8" cy="4" rx="4.8" ry="2" />
        <path d="M3.2 4v8c0 1.1 2.15 2 4.8 2s4.8-.9 4.8-2V4" />
      </svg>
    );
  }
  if (geom === "sphere" || geom === "torus" || geom === "circle") {
    return (
      <svg className="size-3.5 shrink-0 text-muted-foreground" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <circle cx="8" cy="8" r="5" />
        <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (geom === "plane" || geom === "face" || geom === "surface") {
    return (
      <svg className="size-3.5 shrink-0 text-muted-foreground" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <polygon points="2.5,5.2 10.6,2.6 13.5,10.8 5.4,13.4" />
      </svg>
    );
  }
  if (geom === "line" || geom === "edge" || geom === "curve") {
    return (
      <svg className="size-3.5 shrink-0 text-muted-foreground" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <line x1="3.2" y1="12.8" x2="12.8" y2="3.2" />
        <circle cx="3.2" cy="12.8" r="1.4" fill="currentColor" stroke="none" />
        <circle cx="12.8" cy="3.2" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg className="size-3.5 shrink-0 text-muted-foreground" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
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
  const [position, setPosition] = useState(null);
  const [dragging, setDragging] = useState(false);
  const panelRef = useRef(null);
  const dragStateRef = useRef(null);
  const copyTimerRef = useRef(0);

  useEffect(() => () => {
    window.clearTimeout(copyTimerRef.current);
  }, []);

  // 窗口缩放时把拖动后的弹窗约束在父容器可视范围内
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const clampPosition = () => {
      const panel = panelRef.current;
      const parent = panel?.offsetParent;
      if (!panel || !parent) {
        return;
      }
      const maxX = Math.max(8, parent.clientWidth - panel.offsetWidth - 8);
      const maxY = Math.max(8, parent.clientHeight - panel.offsetHeight - 8);
      setPosition((current) => (
        current
          ? {
            x: Math.min(Math.max(8, current.x), maxX),
            y: Math.min(Math.max(8, current.y), maxY)
          }
          : null
      ));
    };
    const rafId = window.requestAnimationFrame(clampPosition);
    window.addEventListener("resize", clampPosition);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", clampPosition);
    };
  }, [open]);

  const activeRecord = pendingMeasurement || measurement || null;

  const activeDistanceMode = pendingMeasurement
    ? distanceMode
    : (activeRecord?.distanceMode || distanceMode);

  const { axisMetrics, detailMetrics } = useMemo(() => {
    if (!activeRecord) {
      return { axisMetrics: [], detailMetrics: [] };
    }
    const primaryKey = activeRecord.primary?.key;
    const filtered = (activeRecord.metrics || []).filter((item) => item.key !== primaryKey);
    const axis = [];
    const detail = [];
    for (const item of filtered) {
      if (AXIS_META[item.key]) {
        axis.push(item);
      } else {
        detail.push(item);
      }
    }
    return { axisMetrics: axis, detailMetrics: detail };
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

  // 右上角 ViewCube 位于 top: 96px、尺寸 8.25rem(132px)，底边在 228px；
  // 测量面板默认落在 top: 244px，留出 16px 呼吸间距避免遮挡 ViewCube 底部箭头。
  const panelStyle = position
    ? { left: `${position.x}px`, top: `${position.y}px` }
    : { right: "16px", top: "244px" };

  return (
    <div
      ref={panelRef}
      style={panelStyle}
      className="cad-glass-surface pointer-events-auto absolute z-30 flex max-h-[min(520px,calc(100%-16.5rem))] w-[300px] flex-col overflow-hidden rounded-md border border-[var(--ui-float-border)] text-xs text-sidebar-foreground shadow-[var(--ui-shadow-float)] select-none"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {/* 1. 可拖动标题栏 */}
      <div
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        className={`flex touch-none items-center justify-between border-b border-sidebar-border/80 bg-[var(--ui-chrome-surface)] px-3.5 py-2.5 ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <div className="flex items-center gap-2">
          <GripHorizontal className="size-3.5 text-muted-foreground/70" />
          <span className="flex size-5 items-center justify-center rounded-sm bg-primary/12 text-primary">
            <Ruler className="size-3" strokeWidth={2.2} />
          </span>
          <span className="text-[13px] font-semibold tracking-[0.01em] text-foreground">尺寸测量</span>
          <span className="rounded-sm border border-sidebar-border/70 bg-background/70 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase leading-none text-muted-foreground">
            {unit}
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!hasSelection}
            className="h-6 gap-1 px-1.5 text-[11px] font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-40"
            onClick={onClearMeasurement}
            title="清除当前所选数据对标注"
          >
            <Eraser className="size-3" />
            <span>清除拾取</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-6 text-muted-foreground hover:text-foreground"
            onClick={onClose}
            title="关闭 (Esc)"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 2. 主体滚动区（当前测量） */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3.5">
        {activeRecord ? (
          <div className="space-y-3.5">
            {/* Hero 主读数仪表卡 */}
            <div className="relative overflow-hidden rounded-sm border border-sidebar-border/80 bg-gradient-to-b from-slate-50/95 to-slate-100/50 p-3 dark:from-white/[0.045] dark:to-white/[0.02]">
              <span className="absolute inset-y-0 left-0 w-[3px] bg-primary" aria-hidden="true" />

              <div className="flex items-center justify-between gap-2 pl-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[11px] font-medium text-muted-foreground">
                    {activeRecord.title && activeRecord.primary?.label && activeRecord.title !== activeRecord.primary.label
                      ? `${activeRecord.title} · ${activeRecord.primary.label}`
                      : (activeRecord.primary?.label || activeRecord.title)}
                  </span>
                  {activeRecord.precision === MEASUREMENT_PRECISION.APPROXIMATE ? (
                    <span className="shrink-0 rounded-sm border border-amber-500/30 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300">
                      近似
                    </span>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => handleCopy("hero-primary", primaryText)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-sm border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    copiedKey === "hero-primary"
                      ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                      : "border-sidebar-border/80 bg-[var(--ui-glass-surface)] text-muted-foreground hover:border-primary/50 hover:text-foreground"
                  }`}
                  title="复制主读数"
                >
                  {copiedKey === "hero-primary" ? (
                    <>
                      <Check className="size-3" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              </div>

              {/* 大号分离式数值排版 */}
              <div className="mt-2.5 flex items-baseline pl-1">
                {primaryParts?.isPoint ? (
                  <span className="font-mono text-[15px] font-semibold tracking-tight tabular-nums text-foreground">
                    {primaryParts.number}
                  </span>
                ) : (
                  <>
                    {primaryParts?.approx ? (
                      <span className="mr-1 font-mono text-lg font-medium text-amber-600 dark:text-amber-400">≈</span>
                    ) : null}
                    {primaryParts?.prefix ? (
                      <span className="mr-0.5 font-mono text-[20px] font-medium text-primary">
                        {primaryParts.prefix}
                      </span>
                    ) : null}
                    <span className="font-mono text-[26px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-foreground">
                      {primaryParts?.number}
                    </span>
                    {primaryParts?.unit ? (
                      <span
                        className={`font-mono font-medium text-muted-foreground ${
                          primaryParts.unit === "°" ? "ml-0.5 text-base" : "ml-1.5 text-xs"
                        }`}
                      >
                        {primaryParts.unit}
                      </span>
                    ) : null}
                  </>
                )}
              </div>

              {/* 距离模式三段切换（仅圆柱/球/圆等支持时显示） */}
              {activeRecord.supportsDistanceMode ? (
                <div className="mt-3 grid grid-cols-3 gap-0.5 rounded-sm border border-sidebar-border/70 bg-slate-200/55 p-0.5 dark:bg-black/25">
                  {DISTANCE_MODE_OPTIONS.map((option) => {
                    const active = activeDistanceMode === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => onDistanceModeChange?.(option.id)}
                        className={`rounded-sm py-1 text-center text-[11px] font-medium transition-colors ${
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
              ) : null}
            </div>

            {/* 已选测量对象槽位 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
                  测量对象
                </span>
              </div>

              <div className={`grid gap-2 ${selectedTargets.length > 1 || pendingMeasurement ? "grid-cols-2" : "grid-cols-1"}`}>
                {selectedTargets.map((target, idx) => {
                  const display = formatTargetDisplay(target);
                  const isSecond = idx === 1;
                  return (
                    <div
                      key={`${target.referenceId || target.kind}-${idx}`}
                      className="flex min-w-0 items-center gap-2 rounded-sm border border-sidebar-border/75 bg-slate-50/75 px-2.5 py-2 dark:bg-white/[0.03]"
                    >
                      <span
                        className={`flex size-4.5 shrink-0 items-center justify-center rounded-sm font-mono text-[10px] font-bold ${
                          isSecond
                            ? "bg-orange-500/15 text-orange-600 dark:bg-orange-500/20 dark:text-orange-300"
                            : "bg-sky-500/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300"
                        }`}
                      >
                        {idx === 0 ? "A" : "B"}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <GeometryGlyph target={target} />
                          <span className="truncate font-mono text-[12px] font-semibold text-foreground">
                            {display?.primary}
                          </span>
                        </div>
                        {display?.secondary ? (
                          <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                            {display.secondary}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}

                {pendingMeasurement ? (
                  <div className="flex min-w-0 items-center justify-center rounded-sm border border-dashed border-sky-500/60 bg-sky-500/[0.06] px-2.5 py-2 text-center dark:bg-sky-400/[0.08]">
                    <span className="truncate text-[11px] font-medium text-sky-700 dark:text-sky-300">
                      选第 2 个实体
                    </span>
                  </div>
                ) : null}
              </div>
            </div>

            {/* 轴向正交分量三联卡（ΔX / ΔY / ΔZ） */}
            {axisMetrics.length > 0 ? (
              <div className="space-y-2">
                <span className="block text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
                  轴向分量 ({coordinateFrame === MEASUREMENT_FRAME.ALIGNED && alignmentAvailable ? "摆正系" : "世界系"})
                </span>
                <div className="grid grid-cols-3 gap-1.5">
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
                        className={`group relative overflow-hidden rounded-sm border px-2 py-2 text-left transition-colors ${
                          isCopied
                            ? "border-emerald-500/50 bg-emerald-500/10"
                            : "border-sidebar-border/75 bg-slate-50/75 hover:border-primary/50 hover:bg-slate-100/70 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]"
                        }`}
                        title={`点击复制 ${meta.label}：${fullText}`}
                      >
                        <span className={`absolute inset-x-0 top-0 h-[2px] ${meta.bar}`} aria-hidden="true" />
                        <div className="flex items-center justify-between">
                          <span className={`font-mono text-[10.5px] font-semibold ${meta.text}`}>
                            {meta.label}
                          </span>
                          {isCopied ? (
                            <Check className="size-3 text-emerald-500" />
                          ) : (
                            <Copy className="size-2.5 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground" />
                          )}
                        </div>
                        <div className="mt-1 truncate font-mono text-[12px] font-semibold tabular-nums text-foreground">
                          {parts.approx ? "≈" : ""}{parts.number}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* 其余详细参数列表（整行点击即可复制） */}
            {detailMetrics.length > 0 ? (
              <div className="space-y-1.5">
                <span className="block text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
                  详细参数
                </span>
                <div className="divide-y divide-sidebar-border/55 rounded-sm border border-sidebar-border/75 bg-slate-50/45 dark:bg-white/[0.02]">
                  {detailMetrics.map((item) => {
                    const text = formatMeasurementMetric(item, { unit, decimals });
                    const copyId = `${activeRecord.id || "pending"}-${item.key}`;
                    const isCopied = copiedKey === copyId;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => handleCopy(copyId, text)}
                        className={`group flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${
                          isCopied
                            ? "bg-emerald-500/10"
                            : "hover:bg-sidebar-accent/55 dark:hover:bg-white/[0.045]"
                        }`}
                        title={`点击复制 ${item.label}`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
                          <span className="truncate">{item.label}</span>
                          {item.precision === MEASUREMENT_PRECISION.APPROXIMATE ? (
                            <span className="shrink-0 rounded-sm bg-amber-500/12 px-1 py-0.5 text-[9.5px] font-medium leading-none text-amber-700 dark:text-amber-300">
                              近似
                            </span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[12px] font-medium tabular-nums text-foreground">
                            {text}
                          </span>
                          {isCopied ? (
                            <Check className="size-3 text-emerald-500" />
                          ) : (
                            <Copy className="size-3 text-muted-foreground/40 transition-colors group-hover:text-foreground" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          /* 空状态 */
          <div className="flex flex-col items-center justify-center py-9 text-center">
            <div className="flex size-11 items-center justify-center rounded-sm border border-sidebar-border/75 bg-slate-50/90 text-primary dark:bg-white/[0.03]">
              <Ruler className="size-5" strokeWidth={1.7} />
            </div>
            <div className="mt-3 text-[13px] font-semibold text-foreground">
              点击模型表面、边线或特征点
            </div>
            <p className="mt-1.5 max-w-[220px] text-[11.5px] leading-relaxed text-muted-foreground">
              点选 1 项查看孔径、长度或面积；继续点选第 2 项自动求解距离与夹角。
            </p>
          </div>
        )}
      </div>

      {/* 3. 底部工具控制栏 */}
      <div className="flex items-center justify-between gap-2 border-t border-sidebar-border/80 bg-[var(--ui-chrome-surface)] px-3.5 py-2 text-[11px]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onShowComponentLinesChange?.(!showComponentLines)}
            className={`inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 font-medium transition-colors ${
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
              className="rounded-sm border border-sidebar-border/75 bg-[var(--ui-glass-surface)] px-2 py-1 font-medium text-foreground transition-colors hover:border-primary/50"
              title="切换 ΔX/ΔY/ΔZ 参考坐标系"
            >
              {coordinateFrame === MEASUREMENT_FRAME.ALIGNED ? "摆正系" : "世界系"}
            </button>
          ) : null}
        </div>

        <span className="font-mono text-[10.5px] text-muted-foreground/80">
          Esc 退出
        </span>
      </div>
    </div>
  );
}
