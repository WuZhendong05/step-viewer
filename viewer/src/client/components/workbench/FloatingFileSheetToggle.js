import { PanelLeftClose, SlidersHorizontal } from "lucide-react";
import { cn } from "@/ui/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "../ui/tooltip";
import { DOCK_SURFACE_CLASS, DOCK_TOOLTIP_CLASS } from "./ToolbarButton";

function fileSheetLabel(fileSheetKind = "") {
  if (fileSheetKind === "dxf") {
    return "DXF 图纸面板";
  }
  if (fileSheetKind === "urdf") {
    return "URDF 机器人面板";
  }
  if (fileSheetKind === "srdf") {
    return "SRDF 机器人面板";
  }
  if (fileSheetKind === "sdf") {
    return "SDF 机器人面板";
  }
  if (fileSheetKind === "step") {
    return "STEP 模型面板";
  }
  if (fileSheetKind === "implicit") {
    return "隐式 CAD 模型面板";
  }
  return "文件面板";
}

// 方案 1B：隐藏 44px 顶栏后，画布左上角保留唯一一个悬浮面板开关；
// 面板关闭时停在画布左上角用于展开，面板展开后随视口区域自动贴在面板右侧外缘切换为收起态。
export default function FloatingFileSheetToggle({
  previewMode = false,
  fileSheetKind = "",
  fileSheetOpen = false,
  onToggleFileSheet
}) {
  if (previewMode || !fileSheetKind || typeof onToggleFileSheet !== "function") {
    return null;
  }

  const label = fileSheetOpen
    ? `收起${fileSheetLabel(fileSheetKind)}`
    : `展开${fileSheetLabel(fileSheetKind)}`;

  return (
    <TooltipProvider delayDuration={250}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={label}
            aria-pressed={fileSheetOpen}
            onClick={onToggleFileSheet}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            className={cn(
              "pointer-events-auto absolute left-[14px] top-[14px] z-30 inline-flex size-[34px] items-center justify-center transition-colors select-none",
              DOCK_SURFACE_CLASS,
              "text-sidebar-foreground/80 hover:border-primary/30 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45",
              fileSheetOpen && "border-primary/35 bg-sidebar-accent text-sidebar-accent-foreground"
            )}
          >
            {fileSheetOpen ? (
              <PanelLeftClose className="size-4" strokeWidth={2} aria-hidden="true" />
            ) : (
              <SlidersHorizontal className="size-4" strokeWidth={2} aria-hidden="true" />
            )}
            <span className="sr-only">{label}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8} className={DOCK_TOOLTIP_CLASS}>
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
