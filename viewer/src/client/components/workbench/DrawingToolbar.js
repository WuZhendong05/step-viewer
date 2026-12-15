import { Redo2, Trash2, Undo2 } from "lucide-react";
import { cn } from "@/ui/utils";
import { ScrollArea } from "../ui/scroll-area";
import { TooltipProvider } from "../ui/tooltip";
import ToolbarShell from "./ToolbarShell";
import { ToolbarButton } from "./ToolbarButton";

export default function DrawingToolbar({
  className,
  layout = "wrap",
  drawingToolOptions,
  drawingTool,
  handleSelectDrawingTool,
  handleUndoDrawing,
  handleRedoDrawing,
  handleClearDrawings,
  canUndoDrawing,
  canRedoDrawing,
  drawingStrokes,
  onExitDrawing
}) {
  const historyUndo = handleUndoDrawing;
  const historyRedo = handleRedoDrawing;
  const clearAction = handleClearDrawings;
  const canUndo = canUndoDrawing;
  const canRedo = canRedoDrawing;
  const actionCount = drawingStrokes.length;
  const scrollLayout = layout === "scroll";
  const toolbarButtons = (
    <div
      className={cn(
        "flex gap-1",
        scrollLayout ? "w-max min-w-full flex-nowrap" : "flex-wrap"
      )}
    >
      {drawingToolOptions.map(({ id, label, Icon }) => {
        const active = drawingTool === id;
        return (
          <ToolbarButton
            key={id}
            label={label}
            active={active}
            aria-pressed={active}
            onClick={() => handleSelectDrawingTool(id)}
          >
            <Icon className="size-4" strokeWidth={2} aria-hidden="true" />
          </ToolbarButton>
        );
      })}

      <ToolbarButton
        label="撤销"
        onClick={historyUndo}
        disabled={!canUndo}
      >
        <Undo2 className="size-4" strokeWidth={2} aria-hidden="true" />
      </ToolbarButton>

      <ToolbarButton
        label="重做"
        onClick={historyRedo}
        disabled={!canRedo}
      >
        <Redo2 className="size-4" strokeWidth={2} aria-hidden="true" />
      </ToolbarButton>

      <ToolbarButton
        label="全部清除"
        onClick={clearAction}
        disabled={!actionCount}
      >
        <Trash2 className="size-4" strokeWidth={2} aria-hidden="true" />
      </ToolbarButton>

      {onExitDrawing ? (
        <>
          <span className="mx-0.5 h-5 w-px self-center bg-sidebar-foreground/15" aria-hidden="true" />
          <button
            type="button"
            onClick={onExitDrawing}
            className="h-8 rounded-[5px] px-2.5 text-xs font-semibold text-primary transition hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
          >
            完成批注
          </button>
        </>
      ) : null}
    </div>
  );

  return (
    <ToolbarShell className={cn("rounded-[6px] p-1.5", className)}>
      <TooltipProvider delayDuration={250}>
        {scrollLayout ? (
          <ScrollArea
            className="min-w-0 max-w-full"
            type="auto"
            scrollbars="horizontal"
          >
            {toolbarButtons}
          </ScrollArea>
        ) : toolbarButtons}
      </TooltipProvider>
    </ToolbarShell>
  );
}
