import { useEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";

// Extracted from CadViewer so the zoom pill can live in the shared top-right toolbar row
// (FloatingToolBar) while the camera math stays in the viewer. One control, two hosts.

const DISPLAY_TOOLBAR_BUTTON_CLASSES = "grid size-8 shrink-0 place-items-center rounded-[5px] text-sidebar-foreground/70 transition hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 disabled:pointer-events-none disabled:opacity-50";
const COMPACT_ZOOM_BUTTON_CLASSES = "grid size-6 shrink-0 place-items-center rounded-[4px] text-sidebar-foreground/80 transition hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 disabled:pointer-events-none disabled:opacity-40";
const ZOOM_CONTROL_STEP_PERCENT = 10;

const ZOOM_CONTROL_MIN_PERCENT = 10;
const ZOOM_CONTROL_MAX_PERCENT = 800;

export function normalizeZoomPercent(value, fallback = 100) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.min(ZOOM_CONTROL_MAX_PERCENT, Math.max(ZOOM_CONTROL_MIN_PERCENT, numeric));
}

function formatZoomPercent(value) {
  return `${Math.round(Number(value) || 100)}%`;
}

export function ZoomControl({
  zoomPercent,
  onZoomPercentChange,
  onZoomReset
}) {
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState(formatZoomPercent(zoomPercent));
  const selectOnFocusRef = useRef(false);
  useEffect(() => {
    if (!editing) {
      setInputValue(formatZoomPercent(zoomPercent));
    }
  }, [editing, zoomPercent]);

  const commitInputValue = () => {
    const numericValue = Number(String(inputValue || "").replace(/%/g, "").trim());
    setEditing(false);
    if (!Number.isFinite(numericValue) || numericValue <= 0) {
      const resetValue = 100;
      setInputValue(formatZoomPercent(resetValue));
      onZoomPercentChange?.(resetValue);
      return;
    }
    onZoomPercentChange?.(normalizeZoomPercent(numericValue));
  };
  const adjustZoom = (delta) => {
    onZoomPercentChange?.(normalizeZoomPercent(Math.round(zoomPercent) + delta));
  };

  return (
    <div
      className="flex h-8 w-fit items-center gap-1"
      role="toolbar"
      aria-label="缩放控制"
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
    >
      <button
        type="button"
        aria-label="缩小"
        title="缩小"
        className={DISPLAY_TOOLBAR_BUTTON_CLASSES}
        onClick={(event) => {
          event.stopPropagation();
          adjustZoom(-ZOOM_CONTROL_STEP_PERCENT);
        }}
      >
        <Minus className="size-4" strokeWidth={2.25} aria-hidden="true" />
      </button>
      <input
        type="text"
        inputMode="numeric"
        aria-label="缩放百分比"
        spellCheck={false}
        className="h-8 w-11 min-w-0 rounded-sm border border-transparent bg-transparent px-0 text-center text-lg font-medium tabular-nums text-sidebar-foreground outline-none transition focus-visible:border-ring focus-visible:bg-sidebar-accent/40 focus-visible:ring-2 focus-visible:ring-ring/35"
        value={inputValue}
        onFocus={(event) => {
          const input = event.currentTarget;
          selectOnFocusRef.current = true;
          setEditing(true);
          setInputValue(String(Math.round(zoomPercent)));
          window.requestAnimationFrame(() => {
            if (!selectOnFocusRef.current) {
              return;
            }
            input.select();
            selectOnFocusRef.current = false;
          });
        }}
        onMouseUp={(event) => {
          if (!selectOnFocusRef.current) {
            return;
          }
          event.preventDefault();
          event.currentTarget.select();
          selectOnFocusRef.current = false;
        }}
        onClick={(event) => {
          if (String(event.currentTarget.value || "").includes("%")) {
            event.currentTarget.select();
          }
        }}
        onChange={(event) => {
          // Typing cancels the deferred focus-select, or the first digit gets re-selected
          // and the second overwrites it.
          selectOnFocusRef.current = false;
          setInputValue(event.target.value);
        }}
        onBlur={commitInputValue}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitInputValue();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
            setInputValue(formatZoomPercent(zoomPercent));
            event.currentTarget.blur();
          }
        }}
      />
      <button
        type="button"
        aria-label="放大"
        title="放大"
        className={DISPLAY_TOOLBAR_BUTTON_CLASSES}
        onClick={(event) => {
          event.stopPropagation();
          adjustZoom(ZOOM_CONTROL_STEP_PERCENT);
        }}
      >
        <Plus className="size-4" strokeWidth={2.25} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="重置视图"
        title="重置视图"
        className={DISPLAY_TOOLBAR_BUTTON_CLASSES}
        onClick={(event) => {
          event.stopPropagation();
          onZoomReset?.();
        }}
      >
        <RotateCcw className="size-4" strokeWidth={2.1} aria-hidden="true" />
      </button>
    </div>
  );
}

// 收纳在「更多」菜单中的紧凑缩放行：支持点按 +/- 步进以及点击数字直接输入百分比，
// 交互不关闭外层 DropdownMenu，方便连续微调。
export function CompactZoomRow({
  zoomPercent,
  onZoomPercentChange
}) {
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState(formatZoomPercent(zoomPercent));
  useEffect(() => {
    if (!editing) {
      setInputValue(formatZoomPercent(zoomPercent));
    }
  }, [editing, zoomPercent]);

  const commitInputValue = () => {
    const numericValue = Number(String(inputValue || "").replace(/%/g, "").trim());
    setEditing(false);
    if (!Number.isFinite(numericValue) || numericValue <= 0) {
      setInputValue(formatZoomPercent(100));
      onZoomPercentChange?.(100);
      return;
    }
    onZoomPercentChange?.(normalizeZoomPercent(numericValue));
  };

  const adjustZoom = (delta) => {
    onZoomPercentChange?.(normalizeZoomPercent(Math.round(zoomPercent) + delta));
  };

  return (
    <div
      className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground"
      role="group"
      aria-label="缩放比例"
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <span>缩放比例</span>
      <div className="inline-flex items-center gap-0.5 rounded-[5px] border border-sidebar-border bg-background/80 p-0.5">
        <button
          type="button"
          aria-label="缩小"
          title="缩小"
          className={COMPACT_ZOOM_BUTTON_CLASSES}
          onClick={(event) => {
            event.stopPropagation();
            adjustZoom(-ZOOM_CONTROL_STEP_PERCENT);
          }}
        >
          <Minus className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
        </button>
        <input
          type="text"
          inputMode="numeric"
          aria-label="缩放百分比"
          spellCheck={false}
          className="h-6 w-11 min-w-0 rounded-[4px] border border-transparent bg-transparent px-0 text-center text-xs font-semibold tabular-nums text-sidebar-foreground outline-none transition focus-visible:border-ring focus-visible:bg-sidebar-accent/40"
          value={inputValue}
          onFocus={(event) => {
            setEditing(true);
            setInputValue(String(Math.round(zoomPercent)));
            const input = event.currentTarget;
            window.requestAnimationFrame(() => input.select());
          }}
          onChange={(event) => {
            setInputValue(event.target.value);
          }}
          onBlur={commitInputValue}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              commitInputValue();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setEditing(false);
              setInputValue(formatZoomPercent(zoomPercent));
              event.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          aria-label="放大"
          title="放大"
          className={COMPACT_ZOOM_BUTTON_CLASSES}
          onClick={(event) => {
            event.stopPropagation();
            adjustZoom(ZOOM_CONTROL_STEP_PERCENT);
          }}
        >
          <Plus className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

