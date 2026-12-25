import { useEffect, useRef, useState } from "react";
import { Box, ChevronDown, ChevronLeft, ChevronRight, GripVertical, Spline, X } from "lucide-react";
import { cn } from "@/ui/utils";
import {
  FLOATING_SELECTION_HUD_DEFAULT_WIDTH,
  clampSelectionHudPosition,
  clampSelectionHudWidth,
  computeSelectionHudDragPosition,
  computeSelectionHudResize
} from "@/workbench/floatingSelectionHudLayout";
import { DOCK_SURFACE_CLASS } from "./ToolbarButton";
import {
  extractStepReferenceDetail,
  formatReferenceNumber,
  REFERENCE_AXES
} from "./StepReferenceSection";

function itemKey(item) {
  return String(item?.id || item?.occurrenceId || item?.displaySelector || "").trim();
}

function GeometryTypeIcon({ detail }) {
  if (detail.kind === "part" || detail.selectorType === "shape" || detail.selectorType === "occurrence") {
    return <Box className="size-[14px]" strokeWidth={2} aria-hidden="true" />;
  }
  if (detail.selectorType === "edge") {
    return <Spline className="size-[14px]" strokeWidth={2} aria-hidden="true" />;
  }
  if (detail.radius != null) {
    return (
      <svg
        className="size-[14px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <ellipse cx="12" cy="5" rx="7" ry="3" />
        <path d="M5 5v14c0 1.66 3.13 3 7 3s7-1.34 7-3V5" />
      </svg>
    );
  }
  return (
    <svg
      className="size-[14px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 8a2 2 0 0 1 1-1.73l7-4a2 2 0 0 1 2 0l7 4A2 2 0 0 1 21 8l-9 5.2L3 8Z" fill="currentColor" fillOpacity="0.22" />
      <path d="M3 12.5 12 17.7l9-5.2" />
    </svg>
  );
}

function HudRow({ label, children }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-[13.5px] leading-[1.45]">
      <span className="shrink-0 text-[13px] text-muted-foreground">{label}</span>
      <div className="inline-flex min-w-0 flex-wrap items-baseline justify-end gap-x-1 gap-y-0.5 break-words text-right font-mono text-[13.5px] font-medium tabular-nums text-sidebar-foreground">
        {children}
      </div>
    </div>
  );
}

function HudCoordValue({ vector, digits = 2 }) {
  const values = Array.isArray(vector) ? vector : [];
  return (
    <span className="inline-flex flex-wrap justify-end gap-x-[7px] gap-y-0.5 font-mono text-[13px] font-medium tabular-nums">
      {REFERENCE_AXES.map((axis, index) => (
        <span key={axis.key} className="inline-flex items-baseline gap-[2.5px]">
          <span className={cn("text-[12px] font-semibold", axis.className)}>{axis.key}</span>
          <span>{formatReferenceNumber(values[index], digits)}</span>
        </span>
      ))}
    </span>
  );
}

// 左下角选中面信息浮卡：
// 与底部 FloatingToolBar 共用 DOCK_SURFACE_CLASS 浮岛视觉语言；
// 默认停靠左下角（默认宽度 220px），支持拖动标题栏改变位置、双击标题栏复位、拖动左右边缘自由调整宽度；
// 仅在左侧面板收起、非测量/非自动旋转模式且有选中元素时展示，避免与左侧「参考信息」重复。
export default function FloatingSelectionHud({
  visible = false,
  references = [],
  onClearSelection
}) {
  const items = Array.isArray(references) ? references.filter(Boolean) : [];
  const count = items.length;
  const idsKey = items.map(itemKey).join("|");
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [position, setPosition] = useState(null);
  const [width, setWidth] = useState(FLOATING_SELECTION_HUD_DEFAULT_WIDTH);
  const [dragging, setDragging] = useState(false);
  const [resizingSide, setResizingSide] = useState(null);
  const panelRef = useRef(null);
  const dragStateRef = useRef(null);
  const resizeStateRef = useRef(null);

  useEffect(() => {
    setIndex(count > 0 ? count - 1 : 0);
  }, [idsKey, count]);

  // 容器缩放或卡片展开/切换内容导致尺寸变化时，保持已拖动浮卡在可视区域内
  useEffect(() => {
    if (!visible || !count) {
      return undefined;
    }
    const syncBounds = () => {
      if (dragStateRef.current || resizeStateRef.current) {
        return;
      }
      const panel = panelRef.current;
      const parent = panel?.offsetParent;
      if (!panel || !parent) {
        return;
      }
      const parentWidth = parent.clientWidth;
      const parentHeight = parent.clientHeight;
      setWidth((current) => {
        const next = clampSelectionHudWidth(current, { parentWidth });
        return next === current ? current : next;
      });
      setPosition((current) => {
        if (!current) {
          return null;
        }
        const next = clampSelectionHudPosition(current, {
          parentWidth,
          parentHeight,
          panelWidth: panel.offsetWidth,
          panelHeight: panel.offsetHeight
        });
        if (!next || (next.x === current.x && next.y === current.y)) {
          return current;
        }
        return next;
      });
    };

    const rafId = window.requestAnimationFrame(syncBounds);
    window.addEventListener("resize", syncBounds);

    let observer = null;
    if (typeof ResizeObserver !== "undefined" && panelRef.current) {
      observer = new ResizeObserver(syncBounds);
      observer.observe(panelRef.current);
      if (panelRef.current.offsetParent) {
        observer.observe(panelRef.current.offsetParent);
      }
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", syncBounds);
      observer?.disconnect();
    };
  }, [visible, count, expanded, idsKey, index]);

  if (!visible || !count) {
    return null;
  }

  const safeIndex = Math.min(Math.max(index, 0), count - 1);
  const detail = extractStepReferenceDetail(items[safeIndex]);
  if (!detail) {
    return null;
  }

  const secondaryLabels = [
    detail.center ? "中心" : null,
    detail.normal ? "法向" : null,
    detail.component ? "组件" : null,
    detail.path ? "路径" : null
  ].filter(Boolean);
  const hasSecondary = secondaryLabels.length > 0;
  const hasCore = Boolean(
    detail.measureLabel ||
    detail.radius != null ||
    detail.dims ||
    detail.partCount != null
  );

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
    setPosition({ x: Math.round(startLeft), y: Math.round(startTop) });
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleDragMove = (event) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const nextPosition = computeSelectionHudDragPosition(drag, event.clientX, event.clientY);
    if (nextPosition) {
      setPosition(nextPosition);
    }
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

  const handleResizeStart = (side, event) => {
    if (event.button !== 0) {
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
    resizeStateRef.current = {
      side,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startWidth: panel.offsetWidth,
      startLeft: panelRect.left - parentRect.left,
      startTop: panelRect.top - parentRect.top,
      parentWidth: parent.clientWidth,
      position
    };
    setResizingSide(side);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleResizeMove = (event) => {
    const resize = resizeStateRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }
    const next = computeSelectionHudResize(resize, event.clientX);
    if (!next) {
      return;
    }
    setWidth(next.width);
    if (resize.side === "left") {
      setPosition(next.position);
    }
  };

  const handleResizeEnd = (event) => {
    const resize = resizeStateRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }
    resizeStateRef.current = null;
    setResizingSide(null);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const headerMetaText = detail.selector
    ? `${detail.typeLabel} · ${detail.selector}`
    : detail.typeLabel;

  const panelStyle = position
    ? { left: `${position.x}px`, top: `${position.y}px`, width: `${width}px` }
    : { width: `${width}px` };

  return (
    <section
      ref={panelRef}
      aria-label="选中元素参考信息"
      style={panelStyle}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      className={cn(
        DOCK_SURFACE_CLASS,
        "pointer-events-auto absolute z-[28] max-w-[calc(100%-16px)] px-2 py-1.5 select-none",
        !position && "bottom-[76px] left-[14px] lg:bottom-[18px]"
      )}
    >
      {/* 左侧宽度调整手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动左侧边缘调整浮卡宽度"
        title="拖动调整宽度"
        onPointerDown={(event) => handleResizeStart("left", event)}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
        className="group/hud-resize absolute inset-y-1.5 -left-1 z-10 flex w-2 cursor-ew-resize touch-none items-center justify-center"
      >
        <span
          className={cn(
            "h-8 w-[2px] rounded-full transition-colors",
            resizingSide === "left"
              ? "bg-ring"
              : "bg-transparent group-hover/hud-resize:bg-ring/65"
          )}
        />
      </div>

      {/* 右侧宽度调整手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动右侧边缘调整浮卡宽度"
        title="拖动调整宽度"
        onPointerDown={(event) => handleResizeStart("right", event)}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
        className="group/hud-resize absolute inset-y-1.5 -right-1 z-10 flex w-2 cursor-ew-resize touch-none items-center justify-center"
      >
        <span
          className={cn(
            "h-8 w-[2px] rounded-full transition-colors",
            resizingSide === "right"
              ? "bg-ring"
              : "bg-transparent group-hover/hud-resize:bg-ring/65"
          )}
        />
      </div>

      {/* 可拖动标题栏（双击恢复默认左下角位置） */}
      <div
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        onDoubleClick={handleHeaderDoubleClick}
        title="拖动移动位置，双击恢复默认位置"
        className={cn(
          "flex min-h-7 touch-none items-center gap-1 pb-[5px] pt-px",
          dragging ? "cursor-grabbing" : "cursor-grab"
        )}
      >
        <GripVertical
          className="-ml-0.5 size-3 shrink-0 text-muted-foreground/55"
          strokeWidth={2}
          aria-hidden="true"
        />
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] border border-primary/20 bg-sidebar-accent text-sidebar-accent-foreground">
          <GeometryTypeIcon detail={detail} />
        </span>

        <div className="flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden">
          <span
            title={detail.subtitle}
            className="min-w-0 flex-[1_1_auto] truncate text-[14px] font-semibold tracking-[0.01em] text-sidebar-foreground"
          >
            {detail.subtitle}
          </span>
          <span
            title={headerMetaText}
            className="min-w-0 flex-[0_1_auto] truncate font-mono text-[12.5px] leading-none text-muted-foreground"
          >
            {headerMetaText}
          </span>
        </div>

        <div className="ml-auto inline-flex shrink-0 items-center gap-0.5">
          {count > 1 ? (
            <div className="mr-0.5 inline-flex items-center gap-px rounded-[5px] bg-muted/70 p-px">
              <button
                type="button"
                aria-label="上一项"
                title="上一项"
                onClick={() => setIndex((current) => (current - 1 + count) % count)}
                className="inline-flex size-[22px] items-center justify-center rounded-[4px] text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <ChevronLeft className="size-[13px]" strokeWidth={2.2} aria-hidden="true" />
              </button>
              <span
                role="status"
                className="px-0.5 font-mono text-[12.5px] font-medium tabular-nums text-sidebar-foreground"
              >
                {`${safeIndex + 1}/${count}`}
              </span>
              <button
                type="button"
                aria-label="下一项"
                title="下一项"
                onClick={() => setIndex((current) => (current + 1) % count)}
                className="inline-flex size-[22px] items-center justify-center rounded-[4px] text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <ChevronRight className="size-[13px]" strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {typeof onClearSelection === "function" ? (
            <button
              type="button"
              aria-label="取消选中"
              title="取消选中"
              onClick={onClearSelection}
              className="inline-flex size-6 items-center justify-center rounded-[5px] border border-transparent text-sidebar-foreground/68 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
            >
              <X className="size-[14px]" strokeWidth={2.2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {hasCore || hasSecondary ? (
        <div className="mx-px mb-1.5 h-px bg-sidebar-foreground/10" aria-hidden="true" />
      ) : null}

      <div className="flex flex-col gap-1 px-0.5 pb-px">
        {detail.partCount != null ? (
          <HudRow label="部件数">{formatReferenceNumber(detail.partCount, 0)}</HudRow>
        ) : null}
        {detail.measureLabel ? (
          <HudRow label={detail.measureLabel}>
            {`${formatReferenceNumber(detail.measureValue)}\u00A0${detail.measureUnit}`}
          </HudRow>
        ) : null}
        {detail.radius != null ? (
          <HudRow label="半径">
            <span>{`R\u00A0${formatReferenceNumber(detail.radius)}\u00A0mm`}</span>
            <span className="inline-flex items-center rounded-[4px] bg-sidebar-accent px-[5px] py-[0.5px] text-[12.5px] font-semibold leading-[1.35] text-sidebar-accent-foreground">
              {`Ø${formatReferenceNumber(detail.radius * 2)}`}
            </span>
          </HudRow>
        ) : null}
        {detail.dims ? (
          <HudRow label="尺寸">
            {`${formatReferenceNumber(detail.dims[0])} × ${formatReferenceNumber(detail.dims[1])} × ${formatReferenceNumber(detail.dims[2])}\u00A0mm`}
          </HudRow>
        ) : null}

        {hasSecondary && (expanded || !hasCore) ? (
          <div
            className={cn(
              "flex flex-col gap-1",
              hasCore && "mt-[3px] border-t border-dashed border-sidebar-foreground/12 pt-1.5"
            )}
          >
            {detail.center ? (
              <HudRow label="中心">
                <HudCoordValue vector={detail.center} digits={2} />
              </HudRow>
            ) : null}
            {detail.normal ? (
              <HudRow label="法向">
                <HudCoordValue vector={detail.normal} digits={3} />
              </HudRow>
            ) : null}
            {detail.component ? (
              <HudRow label="组件">
                <span title={detail.component} className="max-w-full truncate font-sans font-normal">
                  {detail.component}
                </span>
              </HudRow>
            ) : null}
            {detail.path ? (
              <HudRow label="路径">
                <span title={detail.path} className="max-w-full truncate">
                  {detail.path}
                </span>
              </HudRow>
            ) : null}
          </div>
        ) : null}
      </div>

      {hasSecondary && hasCore ? (
        <div className="mt-[3px] flex items-center justify-between gap-1 border-t border-sidebar-foreground/8 pt-1">
          <span
            title={expanded ? "已显示全部几何属性" : secondaryLabels.join(" · ")}
            className="min-w-0 truncate text-[12.5px] text-muted-foreground/80"
          >
            {expanded ? "已显示全部几何属性" : secondaryLabels.join(" · ")}
          </span>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
            className={cn(
              "inline-flex h-6 shrink-0 items-center gap-[3px] rounded-[5px] border border-transparent px-[7px] text-[12.5px] font-medium text-sidebar-foreground/72 transition-colors",
              "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45",
              expanded && "border-primary/22 bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
            )}
          >
            <span>{expanded ? "收起" : "展开"}</span>
            <ChevronDown
              className={cn("size-3 transition-transform duration-150", expanded && "rotate-180")}
              strokeWidth={2.4}
              aria-hidden="true"
            />
          </button>
        </div>
      ) : null}
    </section>
  );
}
