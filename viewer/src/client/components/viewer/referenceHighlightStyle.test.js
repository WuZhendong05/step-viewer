import test from "node:test";
import assert from "node:assert/strict";
import {
  REFERENCE_FACE_SELECTED_FILL_OPACITY,
  REFERENCE_HOVER_EDGE_COLOR,
  REFERENCE_HOVER_EDGE_WIDTH,
  REFERENCE_SELECTED_EDGE_COLOR,
  REFERENCE_SELECTED_EDGE_WIDTH,
  REFERENCE_SELECTED_FACE_COLOR,
  resolveReferenceHighlightStyle
} from "../../../../packages/cadjs/src/lib/viewer/referenceGeometry.js";

test("hovered-only face highlights boundary edges without face fill", () => {
  const style = resolveReferenceHighlightStyle({
    selectorType: "face",
    selected: false,
    hovered: true,
    edgeOpacity: 1
  });
  assert.equal(style.showFill, false);
  assert.equal(style.fillOpacity, 0);
  assert.equal(style.edgeColor, REFERENCE_HOVER_EDGE_COLOR);
  assert.equal(style.edgeColor, "#2563eb");
  assert.equal(style.edgeWidth, REFERENCE_HOVER_EDGE_WIDTH);
  assert.equal(style.edgeWidth, 2.5);
  assert.equal(style.edgeRenderOrder, 27);
});

test("selected face fills surface and outlines boundary with distinct darker edge", () => {
  const style = resolveReferenceHighlightStyle({
    selectorType: "face",
    selected: true,
    hovered: false,
    edgeOpacity: 1
  });
  assert.equal(style.showFill, true);
  assert.equal(style.fillColor, REFERENCE_SELECTED_FACE_COLOR);
  assert.equal(style.fillColor, "#8dc5ff");
  assert.equal(style.fillOpacity, REFERENCE_FACE_SELECTED_FILL_OPACITY);
  assert.equal(style.fillOpacity, 1);
  assert.equal(style.edgeColor, REFERENCE_SELECTED_EDGE_COLOR);
  assert.equal(style.edgeColor, "#1d4ed8");
  assert.equal(style.edgeWidth, REFERENCE_SELECTED_EDGE_WIDTH);
  assert.equal(style.edgeWidth, 2.5);
  assert.equal(style.edgeRenderOrder, 26);
});

test("selected face stays in selected fill+edge state when hovered again", () => {
  const style = resolveReferenceHighlightStyle({
    selectorType: "face",
    selected: true,
    hovered: true,
    edgeOpacity: 1
  });
  assert.equal(style.showFill, true);
  assert.equal(style.fillColor, "#8dc5ff");
  assert.equal(style.fillOpacity, 1);
  assert.equal(style.edgeColor, "#1d4ed8");
  assert.equal(style.edgeWidth, 2.5);
  assert.equal(style.edgeRenderOrder, 26);
});

test("edge hover and selection use matching edge colors and widths without face fill", () => {
  const hoverEdge = resolveReferenceHighlightStyle({
    selectorType: "edge",
    selected: false,
    hovered: true
  });
  assert.equal(hoverEdge.showFill, false);
  assert.equal(hoverEdge.edgeColor, "#2563eb");
  assert.equal(hoverEdge.edgeWidth, 2.5);

  const selectedEdge = resolveReferenceHighlightStyle({
    selectorType: "edge",
    selected: true,
    hovered: false
  });
  assert.equal(selectedEdge.showFill, false);
  assert.equal(selectedEdge.edgeColor, "#1d4ed8");
  assert.equal(selectedEdge.edgeWidth, 2.5);
});
