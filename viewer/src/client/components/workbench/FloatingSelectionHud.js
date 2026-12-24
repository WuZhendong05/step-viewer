import { useEffect, useState } from "react";
import { Box, ChevronDown, ChevronLeft, ChevronRight, Spline, X } from "lucide-react";
import { cn } from "@/ui/utils";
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
    return <Box className="size-[13px]" strokeWidth={2} aria-hidden="true" />;
  }
  if (detail.selectorType === "edge") {
    return <Spline className="size-[13px]" strokeWidth={2} aria-hidden="true" />;
  }
  if (detail.radius != null) {
    return (
      <svg
        className="size-[13px]"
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
      className="size-[13px]"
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
    <div className="flex items-baseline justify-between gap-2.5 text-[12px] leading-[1.45]">
      <span className="shrink-0 text-[11.5px] text-muted-foreground">{label}</span>
      <div className="min-w-0 text-right font-mono text-[12px] font-medium tabular-nums text-sidebar-foreground">
        {children}
      </div>
    </div>
  );
}

function HudCoordValue({ vector, digits = 2 }) {
  const values = Array.isArray(vector) ? vector : [];
  return (
    <span className="inline-flex flex-wrap justify-end gap-x-[7px] gap-y-0.5 font-mono text-[11.5px] font-medium tabular-nums">
      {REFERENCE_AXES.map((axis, index) => (
        <span key={axis.key} className="inline-flex items-baseline gap-[2.5px]">
          <span className={cn("text-[10.5px] font-semibold", axis.className)}>{axis.key}</span>
          <span>{formatReferenceNumber(values[index], digits)}</span>
        </span>
      ))}
    </span>
  );
}

// 左下角极简选中面浮卡（选项 A）：
// 与底部 FloatingToolBar 共用 DOCK_SURFACE_CLASS 浮岛视觉语言；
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

  useEffect(() => {
    setIndex(count > 0 ? count - 1 : 0);
  }, [idsKey, count]);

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

  return (
    <section
      aria-label="选中元素参考信息"
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      className={cn(
        DOCK_SURFACE_CLASS,
        "pointer-events-auto absolute bottom-[76px] left-[14px] z-[28] w-[258px] max-w-[calc(100%-28px)] px-2 py-1.5 select-none lg:bottom-[18px]"
      )}
    >
      <div className="flex min-h-6 items-center gap-1.5 pb-[5px] pt-px">
        <span className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-[5px] border border-primary/20 bg-sidebar-accent text-sidebar-accent-foreground">
          <GeometryTypeIcon detail={detail} />
        </span>

        <div className="flex min-w-0 flex-1 items-baseline gap-[5px]">
          <span className="truncate text-[12.5px] font-semibold tracking-[0.01em] text-sidebar-foreground">
            {detail.subtitle}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] leading-none text-muted-foreground">
            <span>{detail.typeLabel}</span>
            {detail.selector ? (
              <>
                <span className="opacity-45">·</span>
                <span className="max-w-[64px] truncate">{detail.selector}</span>
              </>
            ) : null}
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
                className="inline-flex size-5 items-center justify-center rounded-[4px] text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <ChevronLeft className="size-3" strokeWidth={2.2} aria-hidden="true" />
              </button>
              <span
                role="status"
                className="px-0.5 font-mono text-[11px] font-medium tabular-nums text-sidebar-foreground"
              >
                {`${safeIndex + 1}/${count}`}
              </span>
              <button
                type="button"
                aria-label="下一项"
                title="下一项"
                onClick={() => setIndex((current) => (current + 1) % count)}
                className="inline-flex size-5 items-center justify-center rounded-[4px] text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <ChevronRight className="size-3" strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {typeof onClearSelection === "function" ? (
            <button
              type="button"
              aria-label="取消选中"
              title="取消选中"
              onClick={onClearSelection}
              className="inline-flex size-[22px] items-center justify-center rounded-[5px] border border-transparent text-sidebar-foreground/68 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
            >
              <X className="size-[13px]" strokeWidth={2.2} aria-hidden="true" />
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
            <span className="ml-[5px] inline-flex items-center rounded-[4px] bg-sidebar-accent px-[5px] py-[0.5px] text-[11px] font-semibold leading-[1.35] text-sidebar-accent-foreground">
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
                <span className="font-sans font-normal">{detail.component}</span>
              </HudRow>
            ) : null}
            {detail.path ? (
              <HudRow label="路径">
                <span className="truncate">{detail.path}</span>
              </HudRow>
            ) : null}
          </div>
        ) : null}
      </div>

      {hasSecondary && hasCore ? (
        <div className="mt-[3px] flex items-center justify-between border-t border-sidebar-foreground/8 pt-1">
          <span className="truncate text-[11px] text-muted-foreground/80">
            {expanded ? "已显示全部几何属性" : secondaryLabels.join(" · ")}
          </span>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
            className={cn(
              "inline-flex h-[22px] shrink-0 items-center gap-[3px] rounded-[5px] border border-transparent px-[7px] text-[11px] font-medium text-sidebar-foreground/72 transition-colors",
              "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45",
              expanded && "border-primary/22 bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
            )}
          >
            <span>{expanded ? "收起" : "展开"}</span>
            <ChevronDown
              className={cn("size-[11px] transition-transform duration-150", expanded && "rotate-180")}
              strokeWidth={2.4}
              aria-hidden="true"
            />
          </button>
        </div>
      ) : null}
    </section>
  );
}
