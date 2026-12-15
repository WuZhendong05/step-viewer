import { useState } from "react";
import { ViewDirectionCubeIcon } from "./CadToolbarIcons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  DockDropdownTrigger,
  DOCK_POPOVER_CLASS
} from "../workbench/ToolbarButton";
import { cn } from "@/ui/utils";

// 展示区浮动工具条上的「切换视图」快捷下拉：固定立方体图标 trigger，展开列出 7 个
// 标准视图方向（俯/仰/前/后/左/右 + 等轴测）。id 与 viewportCameraKit 对齐：
// z=俯、zNeg=仰、xNeg=左、x=右、yNeg=前、y=后（VIEW_PLANE_FACES），isometric=默认等轴测
// （VIEW_PLANE_DEFAULT_PRESET）。方向没有"当前值"枚举状态（相机存快照，不可反推视图名），
// 因此菜单项为普通项、无选中高亮；点击由上层 viewerRef 调 CadViewer 的
// activateViewPlaneFace / activateDefaultViewPlane（仅旋转对齐，与右上角 ViewCube 一致）。
const ORTHO_VIEW_OPTIONS = [
  { id: "z", label: "俯视图（上）" },
  { id: "zNeg", label: "仰视图（下）" },
  { id: "yNeg", label: "前视图" },
  { id: "y", label: "后视图" },
  { id: "xNeg", label: "左视图" },
  { id: "x", label: "右视图" }
];

export function ViewDirectionDropdown({
  disabled = false,
  onSelectView,
  variant = "dock",
  triggerClassName = "",
  iconClassName = "size-[17px]",
  contentAlign = "center",
  contentSide = "top",
  contentSideOffset = 10
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      {variant === "dock" ? (
        <DockDropdownTrigger
          label="视图"
          tooltip="切换标准正交 / 等轴测视角"
          hasDropdown
          disabled={disabled}
          menuOpen={menuOpen}
          className={triggerClassName}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
        >
          <ViewDirectionCubeIcon className={iconClassName} strokeWidth={2} />
        </DockDropdownTrigger>
      ) : (
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="切换视图"
            title="切换视图"
            className={triggerClassName}
            disabled={disabled}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
          >
            <ViewDirectionCubeIcon className={iconClassName} strokeWidth={2} />
            <span className="sr-only">切换视图</span>
          </button>
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent
        align={contentAlign}
        side={contentSide}
        sideOffset={contentSideOffset}
        className={cn("min-w-[148px]", DOCK_POPOVER_CLASS)}
      >
        <DropdownMenuLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
          标准视角
        </DropdownMenuLabel>
        {ORTHO_VIEW_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option.id}
            className="rounded-[5px] py-1.5 text-[13px]"
            onSelect={() => {
              onSelectView?.(option.id);
            }}
          >
            {option.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="rounded-[5px] py-1.5 text-[13px]"
          onSelect={() => {
            onSelectView?.("isometric");
          }}
        >
          <span>等轴测视图</span>
          <span className="ml-auto pl-3 text-[11px] text-muted-foreground">默认</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
