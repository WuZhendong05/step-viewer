import * as React from "react";
import { ChevronUp } from "lucide-react";
import { Button } from "../ui/button";
import { DropdownMenuTrigger } from "../ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "../ui/tooltip";
import { cn } from "@/ui/utils";

export const DOCK_SURFACE_CLASS =
  "cad-glass-surface rounded-[6px] border border-sidebar-border text-sidebar-foreground shadow-[0_10px_28px_-10px_rgba(31,41,55,0.22),0_2px_6px_rgba(31,41,55,0.08)] dark:shadow-[0_14px_32px_-10px_rgba(0,0,0,0.55),0_2px_8px_rgba(0,0,0,0.35)]";

export const DOCK_POPOVER_CLASS =
  "rounded-[6px] border border-sidebar-border p-1.5 shadow-[0_14px_32px_-12px_rgba(31,41,55,0.28),0_2px_8px_rgba(31,41,55,0.1)] dark:shadow-[0_18px_36px_-10px_rgba(0,0,0,0.65),0_2px_8px_rgba(0,0,0,0.4)]";

export const DOCK_TOOLTIP_CLASS =
  "rounded-[6px] px-2.5 py-1.5 text-xs font-normal leading-snug";

export function ToolbarButton({
  label,
  active = false,
  tooltipSide = "top",
  className,
  children,
  ...props
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={active ? "secondary" : "ghost"}
          size="icon-xs"
          className={cn(
            "size-8 rounded-[5px] text-sidebar-foreground/70 shadow-none transition hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/45 data-[variant=secondary]:bg-sidebar-accent data-[variant=secondary]:text-sidebar-accent-foreground data-[variant=secondary]:hover:bg-sidebar-accent",
            className
          )}
          aria-label={label}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide} sideOffset={8} className={DOCK_TOOLTIP_CLASS}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export const DockButtonFace = React.forwardRef(function DockButtonFace(
  {
    label,
    active = false,
    disabled = false,
    hasDropdown = false,
    badge = null,
    dot = false,
    className,
    children,
    ...props
  },
  ref
) {
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      data-active={active ? "true" : "false"}
      className={cn(
        "group relative inline-flex h-12 min-w-[52px] shrink-0 flex-col items-center justify-center gap-[3px] rounded-[5px] border border-transparent px-2 py-[5px] text-sidebar-foreground/75 shadow-none transition-colors select-none",
        "hover:bg-sidebar-accent hover:text-sidebar-foreground",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45",
        "disabled:pointer-events-none disabled:opacity-40",
        "data-[active=true]:border-primary/25 data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground",
        "data-[state=open]:border-primary/25 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground",
        className
      )}
      {...props}
    >
      <span className="relative inline-flex h-[18px] items-center justify-center">
        {children}
        {badge ? (
          <span className="absolute -right-2 -top-1.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-sky-500 px-1 text-[9px] font-bold leading-none text-white">
            {badge}
          </span>
        ) : null}
        {dot ? (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-0.5 size-1.5 rounded-full bg-primary"
          />
        ) : null}
      </span>
      <span className="inline-flex items-center gap-0.5 leading-none">
        <span className="whitespace-nowrap text-[11px] leading-[1.15] tracking-[0.01em] group-data-[active=true]:font-semibold group-data-[state=open]:font-semibold">
          {label}
        </span>
        {hasDropdown ? (
          <ChevronUp
            className="size-2.5 opacity-65 transition-transform duration-150 group-data-[state=open]:rotate-180"
            strokeWidth={2.5}
            aria-hidden="true"
          />
        ) : null}
      </span>
    </button>
  );
});

function DockTooltipContent({ tooltipSide = "top", tooltipText, shortcut }) {
  return (
    <TooltipContent
      side={tooltipSide}
      sideOffset={8}
      className={cn(DOCK_TOOLTIP_CLASS, "inline-flex items-center gap-1.5")}
    >
      <span>{tooltipText}</span>
      {shortcut ? (
        <kbd className="rounded-[3px] border border-border/80 bg-muted/80 px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
          {shortcut}
        </kbd>
      ) : null}
    </TooltipContent>
  );
}

export const DockButton = React.forwardRef(function DockButton(
  {
    label,
    tooltip,
    shortcut,
    disabled = false,
    tooltipSide = "top",
    tooltipOpen,
    ...props
  },
  ref
) {
  const tooltipText = tooltip || label;
  const buttonEl = (
    <DockButtonFace
      ref={ref}
      label={label}
      disabled={disabled}
      aria-label={tooltipText}
      {...props}
    />
  );

  // Disabled buttons swallow pointer events in some browsers; wrapping them in a
  // span keeps the explanatory tooltip accessible (e.g. "当前零件无主加工方向，无需摆正").
  const triggerNode = disabled ? (
    <span className="inline-flex cursor-not-allowed">{buttonEl}</span>
  ) : (
    buttonEl
  );

  return (
    <Tooltip open={tooltipOpen}>
      <TooltipTrigger asChild>{triggerNode}</TooltipTrigger>
      <DockTooltipContent
        tooltipSide={tooltipSide}
        tooltipText={tooltipText}
        shortcut={shortcut}
      />
    </Tooltip>
  );
});

// Combines Radix TooltipTrigger and DropdownMenuTrigger onto the actual button DOM node
// so pointer/keyboard triggers, data-state="open", and ref forwarding all work natively.
export function DockDropdownTrigger({
  label,
  tooltip,
  shortcut,
  tooltipSide = "top",
  menuOpen = false,
  disabled = false,
  ...props
}) {
  const tooltipText = tooltip || label;
  const triggerEl = (
    <DropdownMenuTrigger asChild>
      <DockButtonFace
        label={label}
        disabled={disabled}
        aria-label={tooltipText}
        {...props}
      />
    </DropdownMenuTrigger>
  );

  return (
    <Tooltip open={menuOpen ? false : undefined}>
      <TooltipTrigger asChild>
        {disabled ? (
          <span className="inline-flex cursor-not-allowed">{triggerEl}</span>
        ) : (
          triggerEl
        )}
      </TooltipTrigger>
      <DockTooltipContent
        tooltipSide={tooltipSide}
        tooltipText={tooltipText}
        shortcut={shortcut}
      />
    </Tooltip>
  );
}

export function ToolbarTextButton({
  label,
  active = false,
  tooltipSide = "top",
  className,
  children,
  ...props
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={active ? "secondary" : "ghost"}
          size="sm"
          className={cn(
            "min-h-9 flex-1 touch-manipulation rounded-[5px] px-3 text-xs shadow-none",
            className
          )}
          aria-label={label}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide} sideOffset={8} className={DOCK_TOOLTIP_CLASS}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
