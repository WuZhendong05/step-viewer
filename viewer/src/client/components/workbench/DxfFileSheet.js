import MeshFileSheet from "./MeshFileSheet";
import { buildDxfBendsTab, buildDxfMaterialTab } from "./DxfSettingsSection";
import { buildDxfLayersTab } from "./DxfLayersSection";

export default function DxfFileSheet({
  open,
  isDesktop,
  width,
  selectedEntry,
  onOpenChange,
  onStartResize,
  fileDownloadAvailable,
  viewerServerInfo,
  localFileOpenAvailable,
  fileAccessBusyKey,
  onOpenFileAsset,
  suppressDynamicMetadataStatus,
  statusItems,
  themeTabs = [],
  openSectionIds,
  onOpenSectionIdsChange,
  drawingThicknessMm,
  onThicknessChange,
  drawingUnits,
  onUnitsChange,
  drawingMaterial,
  onMaterialChange,
  onDrawingMaterialReset,
  drawingBends = [],
  onDrawingBendChange,
  drawingBendStyle,
  onDrawingBendStyleChange,
  drawingBendRadiusMm,
  onDrawingBendRadiusChange,
  drawingKFactor,
  onDrawingKFactorChange,
  onDrawingRotateOrientation,
  onDrawingBendsReset,
  onDrawingOrientationReset,
  drawingLayers = [],
  drawingHiddenLayers,
  onDrawingLayerVisibilityChange,
}) {
  return (
    <MeshFileSheet
      open={open}
      kind="dxf"
      title="DXF"
      isDesktop={isDesktop}
      width={width}
      selectedEntry={selectedEntry}
      onOpenChange={onOpenChange}
      onStartResize={onStartResize}
      fileDownloadAvailable={fileDownloadAvailable}
      viewerServerInfo={viewerServerInfo}
      localFileOpenAvailable={localFileOpenAvailable}
      fileAccessBusyKey={fileAccessBusyKey}
      onOpenFileAsset={onOpenFileAsset}
      suppressDynamicMetadataStatus={suppressDynamicMetadataStatus}
      statusItems={statusItems}
      themeTabs={[
        buildDxfMaterialTab({
          thicknessMm: drawingThicknessMm,
          onThicknessChange,
          units: drawingUnits,
          onUnitsChange,
          material: drawingMaterial,
          onMaterialChange,
          onReset: onDrawingMaterialReset,
        }),
        ...(drawingBends.length > 0 ? [buildDxfBendsTab({
          bends: drawingBends,
          onBendChange: onDrawingBendChange,
          bendStyle: drawingBendStyle,
          onBendStyleChange: onDrawingBendStyleChange,
          bendRadiusMm: drawingBendRadiusMm,
          onBendRadiusChange: onDrawingBendRadiusChange,
          kFactor: drawingKFactor,
          onKFactorChange: onDrawingKFactorChange,
          units: drawingUnits,
          onRotateOrientation: onDrawingRotateOrientation,
          onBendsReset: onDrawingBendsReset,
          onOrientationReset: onDrawingOrientationReset,
        })] : []),
        ...(drawingLayers.length > 1 ? [buildDxfLayersTab({
          layers: drawingLayers,
          hiddenLayers: drawingHiddenLayers,
          onLayerVisibilityChange: onDrawingLayerVisibilityChange,
        })] : []),
        ...themeTabs,
      ]}
      openSectionIds={openSectionIds}
      onOpenSectionIdsChange={onOpenSectionIdsChange}
    />
  );
}
