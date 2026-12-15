import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  DISPLAY_MODE_OPTIONS,
  displayModeOptionForValue
} from "./DisplayModeOptions";
import {
  DockDropdownTrigger,
  DOCK_POPOVER_CLASS
} from "../workbench/ToolbarButton";
import { cn } from "@/ui/utils";

const DISPLAY_MODE_SHORT_DESC = Object.freeze({
  solid: "着色+边线",
  rendered: "无边线",
  transparent: "半透明",
  hidden_edges: "虚线内边",
  hidden_lines_removed: "仅可见线",
  unshaded: "纯色无阴影",
  wireframe: "完整网格"
});

// 展示区浮动工具条上的「模式」快捷下拉：trigger 图标与短标签随当前模式动态变化，
// 展开列出全部 7 种显示模式（实体/渲染/透视/…，与右侧「显示→视图→模式」同一份
// DISPLAY_MODE_OPTIONS），单选、当前项自带选中指示。与右侧面板行共用同一 state
// （CadWorkspace.displaySettings.mode），切换自动双向同步。
export function DisplayModeDropdown({
  value,
  onValueChange,
  variant = "dock",
  triggerClassName = "",
  iconClassName = "size-[17px]",
  contentAlign = "center",
  contentSide = "top",
  contentSideOffset = 10
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const current = displayModeOptionForValue(value);
  const ModeIcon = current.Icon;

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      {variant === "dock" ? (
        <DockDropdownTrigger
          label={current.label}
          tooltip={`切换显示模式（当前：${current.label}）`}
          hasDropdown
          menuOpen={menuOpen}
          className={triggerClassName}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
        >
          <ModeIcon className={iconClassName} strokeWidth={2} aria-hidden="true" />
        </DockDropdownTrigger>
      ) : (
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`显示模式：${current.label}`}
            title={`显示模式：${current.label}`}
            className={triggerClassName}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
          >
            <ModeIcon className={iconClassName} strokeWidth={2} aria-hidden="true" />
            <span className="sr-only">{`显示模式：${current.label}`}</span>
          </button>
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent
        align={contentAlign}
        side={contentSide}
        sideOffset={contentSideOffset}
        className={cn("min-w-[172px]", DOCK_POPOVER_CLASS)}
      >
        <DropdownMenuLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
          显示模式
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
          {DISPLAY_MODE_OPTIONS.map((option) => {
            const OptionIcon = option.Icon;
            const shortDesc = DISPLAY_MODE_SHORT_DESC[option.value] || "";
            return (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                title={option.title}
                className="gap-2 rounded-[5px] py-1.5 text-[13px]"
              >
                <OptionIcon className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                <span>{option.label}</span>
                {shortDesc ? (
                  <span className="ml-auto pl-3 text-[11px] text-muted-foreground">
                    {shortDesc}
                  </span>
                ) : null}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
