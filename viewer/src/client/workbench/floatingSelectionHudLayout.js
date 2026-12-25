// 点选面左下角信息浮卡的默认尺寸、可调宽度边界与拖动/调宽坐标约束纯函数。
// 点选面左下角信息浮卡默认宽度为 220px（由原 258px 收窄），支持自由调宽。
export const FLOATING_SELECTION_HUD_DEFAULT_WIDTH = 220;
export const FLOATING_SELECTION_HUD_MIN_WIDTH = 160;
export const FLOATING_SELECTION_HUD_MAX_WIDTH = 480;
export const FLOATING_SELECTION_HUD_EDGE_MARGIN = 8;

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function clampSelectionHudWidth(
  width,
  {
    parentWidth = 0,
    minWidth = FLOATING_SELECTION_HUD_MIN_WIDTH,
    maxWidth = FLOATING_SELECTION_HUD_MAX_WIDTH,
    edgeMargin = FLOATING_SELECTION_HUD_EDGE_MARGIN
  } = {}
) {
  const numericMin = Number.isFinite(Number(minWidth)) && Number(minWidth) > 0
    ? Number(minWidth)
    : FLOATING_SELECTION_HUD_MIN_WIDTH;
  const numericMax = Number.isFinite(Number(maxWidth)) && Number(maxWidth) >= numericMin
    ? Number(maxWidth)
    : Math.max(numericMin, FLOATING_SELECTION_HUD_MAX_WIDTH);
  const numericMargin = Number.isFinite(Number(edgeMargin)) && Number(edgeMargin) >= 0
    ? Number(edgeMargin)
    : FLOATING_SELECTION_HUD_EDGE_MARGIN;
  const numericParent = Number(parentWidth);
  const numericWidth = Number.isFinite(Number(width)) && Number(width) > 0
    ? Number(width)
    : FLOATING_SELECTION_HUD_DEFAULT_WIDTH;

  let effectiveMax = numericMax;
  if (Number.isFinite(numericParent) && numericParent > 0) {
    const available = Math.floor(numericParent - numericMargin * 2);
    if (available > 0 && available < numericMin) {
      return available;
    }
    if (available >= numericMin) {
      effectiveMax = Math.min(numericMax, available);
    }
  }

  return Math.round(clampNumber(numericWidth, numericMin, Math.max(numericMin, effectiveMax)));
}

export function clampSelectionHudPosition(
  position,
  {
    parentWidth = 0,
    parentHeight = 0,
    panelWidth = FLOATING_SELECTION_HUD_DEFAULT_WIDTH,
    panelHeight = 0,
    edgeMargin = FLOATING_SELECTION_HUD_EDGE_MARGIN
  } = {}
) {
  if (!position || !Number.isFinite(Number(position.x)) || !Number.isFinite(Number(position.y))) {
    return null;
  }
  const margin = Number.isFinite(Number(edgeMargin)) && Number(edgeMargin) >= 0
    ? Number(edgeMargin)
    : FLOATING_SELECTION_HUD_EDGE_MARGIN;
  const safeParentWidth = Number.isFinite(Number(parentWidth)) ? Number(parentWidth) : 0;
  const safeParentHeight = Number.isFinite(Number(parentHeight)) ? Number(parentHeight) : 0;
  const safePanelWidth = Number.isFinite(Number(panelWidth)) ? Number(panelWidth) : 0;
  const safePanelHeight = Number.isFinite(Number(panelHeight)) ? Number(panelHeight) : 0;

  const maxX = safeParentWidth > 0
    ? Math.max(margin, safeParentWidth - safePanelWidth - margin)
    : Number(position.x);
  const maxY = safeParentHeight > 0
    ? Math.max(margin, safeParentHeight - safePanelHeight - margin)
    : Number(position.y);

  return {
    x: Math.round(clampNumber(Number(position.x), margin, maxX)),
    y: Math.round(clampNumber(Number(position.y), margin, maxY))
  };
}

export function computeSelectionHudDragPosition(dragState, clientX, clientY) {
  if (!dragState) {
    return null;
  }
  const dx = Number(clientX) - Number(dragState.startClientX);
  const dy = Number(clientY) - Number(dragState.startClientY);
  return clampSelectionHudPosition(
    {
      x: Number(dragState.startLeft) + dx,
      y: Number(dragState.startTop) + dy
    },
    {
      parentWidth: dragState.parentWidth,
      parentHeight: dragState.parentHeight,
      panelWidth: dragState.panelWidth,
      panelHeight: dragState.panelHeight,
      edgeMargin: dragState.edgeMargin
    }
  );
}

export function computeSelectionHudResize(resizeState, clientX) {
  if (!resizeState) {
    return null;
  }
  const dx = Number(clientX) - Number(resizeState.startClientX);
  const margin = Number.isFinite(Number(resizeState.edgeMargin)) && Number(resizeState.edgeMargin) >= 0
    ? Number(resizeState.edgeMargin)
    : FLOATING_SELECTION_HUD_EDGE_MARGIN;
  const minWidth = Number.isFinite(Number(resizeState.minWidth)) && Number(resizeState.minWidth) > 0
    ? Number(resizeState.minWidth)
    : FLOATING_SELECTION_HUD_MIN_WIDTH;
  const maxWidth = Number.isFinite(Number(resizeState.maxWidth)) && Number(resizeState.maxWidth) >= minWidth
    ? Number(resizeState.maxWidth)
    : FLOATING_SELECTION_HUD_MAX_WIDTH;
  const startWidth = Number(resizeState.startWidth) || FLOATING_SELECTION_HUD_DEFAULT_WIDTH;
  const startLeft = Number(resizeState.startLeft) || margin;
  const startTop = Number(resizeState.startTop) || margin;
  const parentWidth = Number(resizeState.parentWidth) || 0;

  if (resizeState.side === "left") {
    const rightEdge = startLeft + startWidth;
    const maxByLeftWall = Math.floor(rightEdge - margin);
    const effectiveMax = maxByLeftWall >= minWidth
      ? Math.min(maxWidth, maxByLeftWall)
      : Math.max(minWidth, Math.min(maxWidth, startWidth));
    const nextWidth = Math.round(clampNumber(startWidth - dx, minWidth, Math.max(minWidth, effectiveMax)));
    const nextLeft = Math.max(margin, Math.round(rightEdge - nextWidth));
    return {
      width: nextWidth,
      position: {
        x: nextLeft,
        y: Math.round(startTop)
      }
    };
  }

  const maxByRightWall = parentWidth > 0
    ? Math.floor(parentWidth - startLeft - margin)
    : maxWidth;
  const effectiveMax = maxByRightWall >= minWidth
    ? Math.min(maxWidth, maxByRightWall)
    : Math.max(minWidth, Math.min(maxWidth, startWidth));
  const nextWidth = Math.round(clampNumber(startWidth + dx, minWidth, Math.max(minWidth, effectiveMax)));
  return {
    width: nextWidth,
    position: resizeState.position || null
  };
}
