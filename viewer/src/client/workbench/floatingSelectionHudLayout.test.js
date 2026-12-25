import assert from "node:assert/strict";
import test from "node:test";

import {
  FLOATING_SELECTION_HUD_DEFAULT_WIDTH,
  FLOATING_SELECTION_HUD_EDGE_MARGIN,
  FLOATING_SELECTION_HUD_MAX_WIDTH,
  FLOATING_SELECTION_HUD_MIN_WIDTH,
  clampSelectionHudPosition,
  clampSelectionHudWidth,
  computeSelectionHudDragPosition,
  computeSelectionHudResize
} from "./floatingSelectionHudLayout.js";

test("default selection HUD width is 220px", () => {
  assert.equal(FLOATING_SELECTION_HUD_DEFAULT_WIDTH, 220);
});

test("clampSelectionHudWidth respects min, max, and narrow container limits", () => {
  assert.equal(clampSelectionHudWidth(100, { parentWidth: 1200 }), FLOATING_SELECTION_HUD_MIN_WIDTH);
  assert.equal(clampSelectionHudWidth(640, { parentWidth: 1200 }), FLOATING_SELECTION_HUD_MAX_WIDTH);
  assert.equal(clampSelectionHudWidth(300, { parentWidth: 1200 }), 300);
  assert.equal(clampSelectionHudWidth(300, { parentWidth: 260 }), 260 - FLOATING_SELECTION_HUD_EDGE_MARGIN * 2);
  assert.equal(clampSelectionHudWidth(200, { parentWidth: 140 }), 140 - FLOATING_SELECTION_HUD_EDGE_MARGIN * 2);
});

test("computeSelectionHudDragPosition clamps drag target inside container bounds", () => {
  const dragState = {
    startClientX: 200,
    startClientY: 500,
    startLeft: 14,
    startTop: 420,
    parentWidth: 1000,
    parentHeight: 700,
    panelWidth: 172,
    panelHeight: 160
  };

  assert.deepEqual(computeSelectionHudDragPosition(dragState, 320, 350), { x: 134, y: 270 });
  assert.deepEqual(computeSelectionHudDragPosition(dragState, -200, -300), { x: 8, y: 8 });
  assert.deepEqual(computeSelectionHudDragPosition(dragState, 2000, 1500), {
    x: 1000 - 172 - 8,
    y: 700 - 160 - 8
  });
});

test("computeSelectionHudResize widens right edge while keeping bottom-left default anchor", () => {
  const resizeState = {
    side: "right",
    startClientX: 186,
    startWidth: 172,
    startLeft: 14,
    startTop: 500,
    parentWidth: 900,
    position: null
  };

  assert.deepEqual(computeSelectionHudResize(resizeState, 286), {
    width: 272,
    position: null
  });
  assert.deepEqual(computeSelectionHudResize(resizeState, 120), {
    width: FLOATING_SELECTION_HUD_MIN_WIDTH,
    position: null
  });
  assert.deepEqual(computeSelectionHudResize(resizeState, 1200), {
    width: FLOATING_SELECTION_HUD_MAX_WIDTH,
    position: null
  });
  // Container right wall caps width when near the right edge
  assert.deepEqual(
    computeSelectionHudResize({ ...resizeState, startLeft: 650, position: { x: 650, y: 300 } }, 1000),
    {
      width: 900 - 650 - 8,
      position: { x: 650, y: 300 }
    }
  );
});

test("computeSelectionHudResize anchors right edge when dragging left edge", () => {
  const resizeState = {
    side: "left",
    startClientX: 400,
    startWidth: 172,
    startLeft: 400,
    startTop: 320,
    parentWidth: 1000,
    position: { x: 400, y: 320 }
  };

  // Drag left by 80px -> widens to 252px, left shifts to 320px (right edge stays 572px)
  assert.deepEqual(computeSelectionHudResize(resizeState, 320), {
    width: 252,
    position: { x: 320, y: 320 }
  });

  // Drag right beyond minWidth -> clamps to minWidth, right edge stays 572px
  assert.deepEqual(computeSelectionHudResize(resizeState, 500), {
    width: FLOATING_SELECTION_HUD_MIN_WIDTH,
    position: { x: 572 - FLOATING_SELECTION_HUD_MIN_WIDTH, y: 320 }
  });

  // Drag far left past left wall -> stops at edgeMargin (8px), max width = 572 - 8 = 564 capped by 480
  assert.deepEqual(computeSelectionHudResize(resizeState, -500), {
    width: FLOATING_SELECTION_HUD_MAX_WIDTH,
    position: { x: 572 - FLOATING_SELECTION_HUD_MAX_WIDTH, y: 320 }
  });

  // Closer to left wall -> wall caps width below maxWidth
  assert.deepEqual(
    computeSelectionHudResize({ ...resizeState, startLeft: 120, startClientX: 120 }, -200),
    {
      width: 120 + 172 - 8,
      position: { x: 8, y: 320 }
    }
  );
});

test("clampSelectionHudPosition re-clamps card after panel expands or container shrinks", () => {
  assert.equal(clampSelectionHudPosition(null, { parentWidth: 800, parentHeight: 600 }), null);
  assert.deepEqual(
    clampSelectionHudPosition(
      { x: 600, y: 480 },
      { parentWidth: 700, parentHeight: 600, panelWidth: 220, panelHeight: 240 }
    ),
    { x: 700 - 220 - 8, y: 600 - 240 - 8 }
  );
});
