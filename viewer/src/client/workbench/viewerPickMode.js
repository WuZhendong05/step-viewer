import { VIEWER_PICK_MODE } from "cadjs/lib/viewer/constants.js";

// Callers gate on capabilities before reaching here: a format with neither parts nor
// topology never picks, so this function no longer needs to know which format it is.
export function viewerPickModeForRenderPane({
  panToolActive = false,
  measureToolActive = false,
  topologySelectionPending = false,
  topologySelectionUnavailable = false,
  topologySelectionDeferred = false,
  topologyPickingActive = false,
  viewerMode = "",
  assemblyPickingActive = false,
  focusedPartIds = ""
} = {}) {
  // While panning or measuring, ordinary topology picking yields so pointer gestures
  // do not conflict with pan drags or measurement snapping.
  if (panToolActive || measureToolActive) {
    return VIEWER_PICK_MODE.NONE;
  }
  if (topologySelectionPending || topologySelectionUnavailable || topologySelectionDeferred) {
    return VIEWER_PICK_MODE.NONE;
  }
  if (
    viewerMode === "assembly" &&
    !topologyPickingActive &&
    (
      assemblyPickingActive ||
      !String(focusedPartIds || "").trim()
    )
  ) {
    return VIEWER_PICK_MODE.ASSEMBLY;
  }
  return VIEWER_PICK_MODE.AUTO;
}
