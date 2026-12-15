import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Crosshair,
  Ellipsis,
  Hand,
  MousePointer2,
  Orbit,
  Pause,
  Play,
  PenTool,
  RotateCcw,
  Ruler,
  X
} from "lucide-react";
import {
  renderCapabilities,
  supportsTool,
  viewportContentKind,
  VIEWPORT_CONTENT
} from "cadjs/lib/renderCapabilities";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";
import { cn } from "@/ui/utils";
import { TooltipProvider } from "../ui/tooltip";
import DrawingToolbar from "./DrawingToolbar";
import {
  DockButton,
  DockDropdownTrigger,
  DOCK_POPOVER_CLASS,
  DOCK_SURFACE_CLASS
} from "./ToolbarButton";
import { CompactZoomRow } from "../viewer/ZoomControl";
import { DisplayModeDropdown } from "../viewer/DisplayModeDropdown";
import { ViewDirectionDropdown } from "../viewer/ViewDirectionDropdown";
import { BoundingBoxIcon, PartAlignmentIcon } from "../viewer/CadToolbarIcons";

const PREVIEW_TOOLBAR_HIDE_DELAY_MS = 2500;
const DOCK_SEPARATOR_CLASS = "mx-1 h-[30px] w-px shrink-0 bg-sidebar-foreground/12";

// In orbit/preview mode the toolbar stays available but auto-hides: it appears
// on any cursor activity and fades out after a short idle delay (and never
// hides while the pointer is over it). Outside preview mode it is always shown.
function usePreviewToolbarVisibility(previewMode) {
  const [visible, setVisible] = useState(true);
  const hideTimerRef = useRef(0);
  const hoveredRef = useRef(false);
  const previewRef = useRef(previewMode);
  previewRef.current = previewMode;

  const scheduleHide = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    window.clearTimeout(hideTimerRef.current);
    if (!previewRef.current || hoveredRef.current) {
      return;
    }
    hideTimerRef.current = window.setTimeout(() => setVisible(false), PREVIEW_TOOLBAR_HIDE_DELAY_MS);
  }, []);

  const reveal = useCallback(() => {
    setVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    if (!previewMode) {
      window.clearTimeout(hideTimerRef.current);
      hoveredRef.current = false;
      setVisible(true);
      return undefined;
    }
    reveal();
    const onActivity = () => reveal();
    window.addEventListener("pointermove", onActivity, { passive: true });
    window.addEventListener("pointerdown", onActivity, { passive: true });
    return () => {
      window.clearTimeout(hideTimerRef.current);
      window.removeEventListener("pointermove", onActivity);
      window.removeEventListener("pointerdown", onActivity);
    };
  }, [previewMode, reveal]);

  const onToolbarEnter = useCallback(() => {
    hoveredRef.current = true;
    if (typeof window !== "undefined") {
      window.clearTimeout(hideTimerRef.current);
    }
    setVisible(true);
  }, []);
  const onToolbarLeave = useCallback(() => {
    hoveredRef.current = false;
    scheduleHide();
  }, [scheduleHide]);

  return {
    toolbarHidden: previewMode ? !visible : false,
    onToolbarEnter,
    onToolbarLeave
  };
}
function DesktopFloatingToolBar({
  renderFormat,
  floatingCadToolbarPosition,
  zoomControlsVisible = false,
  zoomPercent = 100,
  onZoomPercentChange,
  onZoomReset,
  drawingViewToggle = false,
  drawingViewMode = "3d",
  onDrawingViewModeChange,
  previewMode = false,
  toolbarHidden = false,
  onToolbarEnter,
  onToolbarLeave,
  handleExitPreviewMode,
  selectionToolActive,
  referenceSelectionPending = false,
  referenceSelectionUnavailable = false,
  referenceSelectionDeferred = false,
  urdfPosePickerAvailable = false,
  urdfPosePickerActive = false,
  handleToggleUrdfPosePicker,
  animationAvailable = false,
  animationPlaying = false,
  animationDisabled = false,
  handleAnimationPlayToggle,
  drawToolActive,
  panToolActive,
  measureToolActive = false,
  measurementCount = 0,
  handleSelectTabToolMode,
  viewerLoading,
  selectedMeshData,
  selectedDxfData,
  selectedImplicitModel,
  drawingToolOptions,
  drawingTool,
  handleSelectDrawingTool,
  handleUndoDrawing,
  handleRedoDrawing,
  handleClearDrawings,
  canUndoDrawing,
  canRedoDrawing,
  drawingStrokes,
  handleEnterPreviewMode,
  handleScreenshotCopy,
  displayMode,
  onDisplayModeChange,
  onSelectViewDirection,
  // 零件摆正（方件 primeDirection/assistantDirection → 摆正坐标系；见 workbench/alignmentFrame.js）
  alignmentAvailable = false,
  alignmentEnabled = false,
  onToggleAlignment,
  // 外包围盒 + 尺寸标注（纯几何量，任何模型都适用；见 viewer/boundingBoxGeometry.js）
  boundingBoxEnabled = false,
  onToggleBoundingBox,
  selectedEntry,
  onExportModelFile,
  fileAccessBusyKey = ""
}) {
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // What this format can do, from the one capability table — never re-derived from
  // its identity, so a new format inherits the toolbar by declaring a row.
  const capabilities = renderCapabilities(renderFormat);
  const viewportContent = viewportContentKind(renderFormat) === VIEWPORT_CONTENT.IMPLICIT
    ? selectedImplicitModel
    : selectedMeshData;
  const supportsSelect = supportsTool(renderFormat, "select");
  const supportsPan = supportsTool(renderFormat, "pan");
  const supportsDraw = supportsTool(renderFormat, "draw");
  const supportsMeasure = supportsTool(renderFormat, "measure");
  const captureDisabled = viewerLoading || !viewportContent;
  const selectDisabled = viewerLoading ||
    !viewportContent ||
    referenceSelectionPending ||
    referenceSelectionUnavailable ||
    referenceSelectionDeferred;
  const posePickerDisabled = viewerLoading || !viewportContent || !urdfPosePickerAvailable;
  const selectTooltip = referenceSelectionPending
    ? "正在准备面与特征选择"
    : "点选面与加工特征";
  const showAnimationPlay = capabilities.animations && animationAvailable;
  const animationPlayDisabled = viewerLoading || !viewportContent || animationDisabled;
  const animationLabel = animationPlaying ? "暂停" : "播放";
  const showPrimaryInteractionGroup =
    supportsSelect || supportsMeasure || showAnimationPlay || capabilities.posePicker;
  const inMoreMode = panToolActive || drawToolActive;

  const animationButton = showAnimationPlay ? (
    <DockButton
      label={animationLabel}
      tooltip={animationPlaying ? "暂停模型动画" : "播放模型动画"}
      active={animationPlaying}
      onClick={handleAnimationPlayToggle}
      disabled={animationPlayDisabled}
      aria-pressed={animationPlaying}
    >
      {animationPlaying ? (
        <Pause className="size-[17px]" strokeWidth={2} aria-hidden="true" />
      ) : (
        <Play className="size-[17px]" strokeWidth={2} aria-hidden="true" />
      )}
    </DockButton>
  ) : null;

  // A drawing's own 2D/3D switcher sits in a matching pill to the left of the main dock.
  const drawingViewToolbar = drawingViewToggle ? (
    <div
      className={`${toolbarHidden ? "pointer-events-none" : "pointer-events-auto"} inline-flex w-fit items-center gap-[3px] px-1.5 py-[5px] ${DOCK_SURFACE_CLASS}`}
      onPointerEnter={onToolbarEnter}
      onPointerLeave={onToolbarLeave}
    >
      <DockButton
        label="2D 视图"
        tooltip="切换为俯视 2D 视图"
        active={drawingViewMode === "2d"}
        onClick={() => onDrawingViewModeChange?.("2d")}
      >
        <span className="text-sm font-semibold leading-none">2D</span>
      </DockButton>
      <DockButton
        label="3D 视图"
        tooltip="切换为立体 3D 视图"
        active={drawingViewMode !== "2d"}
        onClick={() => onDrawingViewModeChange?.("3d")}
      >
        <span className="text-sm font-semibold leading-none">3D</span>
      </DockButton>
    </div>
  ) : null;

  const alignmentTooltip = !alignmentAvailable
    ? "当前零件无主加工方向，无需摆正"
    : alignmentEnabled
      ? "点击恢复到原始世界坐标系"
      : "按主加工方向摆正零件（朝上）";

  return (
    <div
      className={`absolute z-20 flex max-w-[calc(100%-24px)] flex-col items-center gap-2 transition-opacity duration-300 ${toolbarHidden ? "opacity-0" : "opacity-100"}`}
      style={floatingCadToolbarPosition}
    >
      {!previewMode && supportsDraw && drawToolActive ? (
        <DrawingToolbar
          className="w-fit max-w-full"
          drawingToolOptions={drawingToolOptions}
          drawingTool={drawingTool}
          handleSelectDrawingTool={handleSelectDrawingTool}
          handleUndoDrawing={handleUndoDrawing}
          handleRedoDrawing={handleRedoDrawing}
          handleClearDrawings={handleClearDrawings}
          canUndoDrawing={canUndoDrawing}
          canRedoDrawing={canRedoDrawing}
          drawingStrokes={drawingStrokes}
          onExitDrawing={() => handleSelectTabToolMode("references")}
        />
      ) : null}

      <TooltipProvider delayDuration={250}>
        <div className="flex w-fit max-w-full items-center gap-1.5 self-center">
          {!previewMode ? drawingViewToolbar : null}

          {previewMode ? (
            // 沉浸自动旋转模式：清晰展示状态并提供显式退出按钮
            <div
              className={`${toolbarHidden ? "pointer-events-none" : "pointer-events-auto"} inline-flex w-fit items-center gap-2.5 py-[7px] pl-3.5 pr-2.5 ${DOCK_SURFACE_CLASS}`}
              onPointerEnter={onToolbarEnter}
              onPointerLeave={onToolbarLeave}
            >
              <span className="text-xs font-medium text-sidebar-foreground/85">
                自动旋转展示中
              </span>
              {showAnimationPlay ? (
                <button
                  type="button"
                  onClick={handleAnimationPlayToggle}
                  disabled={animationPlayDisabled}
                  className="inline-flex items-center gap-1 rounded-[5px] px-2 py-1 text-xs font-medium text-sidebar-foreground/80 transition hover:bg-sidebar-accent hover:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-45"
                >
                  {animationPlaying ? (
                    <Pause className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <Play className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  )}
                  <span>{animationLabel}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleExitPreviewMode}
                className="inline-flex items-center gap-1 rounded-[5px] bg-sidebar-accent px-2.5 py-1 text-xs font-semibold text-sidebar-accent-foreground transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
              >
                <X className="size-3.5" strokeWidth={2.4} aria-hidden="true" />
                <span>退出 (Esc)</span>
              </button>
            </div>
          ) : (
            <div
              role="toolbar"
              aria-label="模型工具栏"
              className={`${toolbarHidden ? "pointer-events-none" : "pointer-events-auto"} inline-flex w-fit max-w-full items-center gap-[3px] self-center px-1.5 py-[5px] ${DOCK_SURFACE_CLASS}`}
              onPointerEnter={onToolbarEnter}
              onPointerLeave={onToolbarLeave}
            >
              {/* 组 1：高频交互模式（选择 / 测量 / 动画或位姿按能力显示） */}
              {showPrimaryInteractionGroup ? (
                <>
                  {supportsSelect ? (
                    <DockButton
                      label="选择"
                      tooltip={selectTooltip}
                      active={referenceSelectionDeferred ? false : selectionToolActive}
                      onClick={() => handleSelectTabToolMode("references")}
                      disabled={selectDisabled}
                      aria-pressed={referenceSelectionDeferred ? false : selectionToolActive}
                    >
                      <MousePointer2 className="size-[17px]" strokeWidth={2} aria-hidden="true" />
                    </DockButton>
                  ) : null}

                  {supportsMeasure ? (
                    <DockButton
                      label="测量"
                      tooltip={measureToolActive ? "退出测量模式" : "测量距离、孔径与角度"}
                      shortcut="M"
                      active={measureToolActive}
                      badge={measurementCount > 0 ? measurementCount : null}
                      onClick={() => handleSelectTabToolMode(measureToolActive ? "references" : "measure")}
                      disabled={captureDisabled}
                      aria-pressed={measureToolActive}
                    >
                      <Ruler className="size-[17px]" strokeWidth={2} aria-hidden="true" />
                    </DockButton>
                  ) : null}

                  {animationButton}

                  {capabilities.posePicker ? (
                    <DockButton
                      label="位姿"
                      tooltip="选择机器人位姿"
                      active={urdfPosePickerActive}
                      onClick={handleToggleUrdfPosePicker}
                      disabled={posePickerDisabled}
                      aria-pressed={urdfPosePickerActive}
                    >
                      <Crosshair className="size-[17px]" strokeWidth={2} aria-hidden="true" />
                    </DockButton>
                  ) : null}

                  <span className={DOCK_SEPARATOR_CLASS} aria-hidden="true" />
                </>
              ) : null}

              {/* 组 2：显示与尺寸 */}
              {capabilities.displayModes && displayMode ? (
                <DisplayModeDropdown
                  value={displayMode}
                  onValueChange={onDisplayModeChange}
                  variant="dock"
                  contentAlign="center"
                  contentSide="top"
                  contentSideOffset={10}
                />
              ) : null}

              <DockButton
                label="尺寸框"
                tooltip={boundingBoxEnabled ? "隐藏外包围盒与长宽高尺寸" : "显示外包围盒与长宽高尺寸"}
                active={boundingBoxEnabled}
                aria-pressed={boundingBoxEnabled}
                onClick={() => onToggleBoundingBox?.(!boundingBoxEnabled)}
              >
                <BoundingBoxIcon className="size-[17px]" strokeWidth={2} />
              </DockButton>

              <span className={DOCK_SEPARATOR_CLASS} aria-hidden="true" />

              {/* 组 3：视角与姿态 */}
              <ViewDirectionDropdown
                onSelectView={onSelectViewDirection}
                disabled={captureDisabled}
                variant="dock"
                contentAlign="center"
                contentSide="top"
                contentSideOffset={10}
              />

              <DockButton
                label="复位"
                tooltip="重置视角与缩放至居中"
                disabled={captureDisabled || !zoomControlsVisible}
                onClick={() => onZoomReset?.()}
              >
                <RotateCcw className="size-[17px]" strokeWidth={2} aria-hidden="true" />
              </DockButton>

              {/* 摆正 / 复位：圆件（无主加工方向）置灰保留并给出解释性提示 */}
              <DockButton
                label={alignmentEnabled ? "已摆正" : "摆正"}
                tooltip={alignmentTooltip}
                active={alignmentEnabled}
                disabled={!alignmentAvailable}
                aria-pressed={alignmentEnabled}
                onClick={() => onToggleAlignment?.(!alignmentEnabled)}
              >
                <PartAlignmentIcon className="size-[17px]" strokeWidth={2} />
              </DockButton>

              <span className={DOCK_SEPARATOR_CLASS} aria-hidden="true" />

              {/* 组 4：低频功能折叠进「更多」（平移 / 批注 / 自动旋转 / 缩放微调） */}
              <DropdownMenu open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
                <DockDropdownTrigger
                  label="更多"
                  tooltip="平移、批注、自动旋转与缩放微调"
                  active={inMoreMode}
                  dot={inMoreMode}
                  menuOpen={moreMenuOpen}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                  }}
                >
                  <Ellipsis className="size-[17px]" strokeWidth={2.2} aria-hidden="true" />
                </DockDropdownTrigger>
                <DropdownMenuContent
                  align="end"
                  side="top"
                  sideOffset={10}
                  className={cn("min-w-[216px]", DOCK_POPOVER_CLASS)}
                >
                  <DropdownMenuLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                    辅助工具
                  </DropdownMenuLabel>

                  {supportsPan ? (
                    <DropdownMenuItem
                      disabled={captureDisabled}
                      className={cn(
                        "gap-2 rounded-[5px] py-1.5 text-[13px]",
                        panToolActive && "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
                      )}
                      onSelect={() => handleSelectTabToolMode(panToolActive ? "references" : "pan")}
                    >
                      <Hand className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                      <span>平移视图</span>
                      <span className="ml-auto inline-flex items-center gap-1 pl-3 text-[11px] font-normal text-muted-foreground">
                        {panToolActive ? (
                          <Check className="size-3.5 text-primary" strokeWidth={2.4} aria-hidden="true" />
                        ) : (
                          "右键可直拖"
                        )}
                      </span>
                    </DropdownMenuItem>
                  ) : null}

                  {supportsDraw ? (
                    <DropdownMenuItem
                      disabled={captureDisabled}
                      className={cn(
                        "gap-2 rounded-[5px] py-1.5 text-[13px]",
                        drawToolActive && "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
                      )}
                      onSelect={() => handleSelectTabToolMode(drawToolActive ? "references" : "draw")}
                    >
                      <PenTool className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                      <span>画面批注</span>
                      <span className="ml-auto inline-flex items-center gap-1 pl-3 text-[11px] font-normal text-muted-foreground">
                        {drawToolActive ? (
                          <Check className="size-3.5 text-primary" strokeWidth={2.4} aria-hidden="true" />
                        ) : (
                          "2D 标记"
                        )}
                      </span>
                    </DropdownMenuItem>
                  ) : null}

                  <DropdownMenuItem
                    disabled={captureDisabled}
                    className="gap-2 rounded-[5px] py-1.5 text-[13px]"
                    onSelect={() => handleEnterPreviewMode?.()}
                  >
                    <Orbit className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                    <span>自动旋转展示</span>
                    <span className="ml-auto pl-3 text-[11px] text-muted-foreground">
                      沉浸浏览
                    </span>
                  </DropdownMenuItem>

                  {zoomControlsVisible ? (
                    <>
                      <DropdownMenuSeparator />
                      <CompactZoomRow
                        zoomPercent={zoomPercent}
                        onZoomPercentChange={onZoomPercentChange}
                      />
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </div>
      </TooltipProvider>
    </div>
  );
}

export default function FloatingToolBar({
  previewMode,
  selectedEntry,
  ...toolbarProps
}) {
  const { toolbarHidden, onToolbarEnter, onToolbarLeave } = usePreviewToolbarVisibility(previewMode);
  if (!selectedEntry) {
    return null;
  }

  return (
    <DesktopFloatingToolBar
      selectedEntry={selectedEntry}
      previewMode={previewMode}
      toolbarHidden={toolbarHidden}
      onToolbarEnter={onToolbarEnter}
      onToolbarLeave={onToolbarLeave}
      {...toolbarProps}
    />
  );
}
