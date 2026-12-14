import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeStepClipSettings
} from "cadjs/lib/viewer/clipPlane.js";
import {
  cloneThemePresetSettings,
  normalizeThemeSettings
} from "cadjs/lib/themeSettings.js";
import {
  CAD_DISPLAY_MODE,
  normalizeDisplaySettings
} from "cadjs/lib/displaySettings.js";
import {
  normalizeViewerRenderState
} from "./renderState.js";

test("viewer render-state normalization preserves current theme and display behavior", () => {
  const themeSettings = cloneThemePresetSettings("dark");
  const displaySettings = {
    mode: CAD_DISPLAY_MODE.WIREFRAME,
    clip: {
      enabled: true,
      axis: "z",
      offset: 0.4,
      invert: true
    }
  };
  const state = normalizeViewerRenderState({
    themeSettings,
    displaySettings
  });

  assert.deepEqual(state.themeSettings, normalizeThemeSettings(themeSettings));
  assert.deepEqual(state.displaySettings, normalizeDisplaySettings(displaySettings));
  assert.equal(state.displayMode, CAD_DISPLAY_MODE.WIREFRAME);
  assert.deepEqual(state.clipSettings, normalizeStepClipSettings({
    enabled: true,
    axis: "z",
    offset: 0.4,
    invert: true
  }));
});

test("viewer render-state normalization keeps viewer-side defaults local", () => {
  const state = normalizeViewerRenderState();

  assert.deepEqual(state.themeSettings, normalizeThemeSettings({}));
  assert.deepEqual(state.displaySettings, normalizeDisplaySettings(null));
  assert.equal(state.displayMode, "solid");
  assert.deepEqual(state.clipSettings, normalizeStepClipSettings(null));
});

test("fixed workbench-light template matches ZWCAD neutral lighting and Scheme A edges", () => {
  const state = normalizeViewerRenderState({
    themeSettings: cloneThemePresetSettings("workbench-light")
  });
  const { themeSettings, displaySettings } = state;

  assert.equal(themeSettings.background.type, "solid");
  assert.equal(themeSettings.background.solidColor, "#ffffff");
  assert.equal(themeSettings.projection, "orthographic");
  assert.equal(themeSettings.floor.enabled, false);
  assert.equal(themeSettings.environment.enabled, false);
  assert.equal(themeSettings.materials.defaultColor, "#d2d2d2");
  assert.equal(themeSettings.materials.overrideSourceColors, true);
  assert.equal(themeSettings.materials.roughness, 0.36);
  assert.equal(themeSettings.materials.metalness, 0);
  assert.equal(themeSettings.lighting.toneMapping, "none");
  assert.equal(themeSettings.lighting.toneMappingExposure, 1);
  assert.equal(themeSettings.lighting.directional.color, "#ffffff");
  assert.equal(themeSettings.lighting.directional.intensity, 4.05);
  assert.equal(themeSettings.lighting.hemisphere.groundColor, "#242424");
  assert.equal(themeSettings.lighting.spot.enabled, false);
  assert.equal(themeSettings.lighting.point.enabled, false);
  assert.equal(themeSettings.lighting.rim.enabled, false);

  assert.equal(displaySettings.edges.color, "#232f35");
  assert.equal(displaySettings.edges.classes.feature.thickness, 1.25);
  assert.equal(displaySettings.edges.classes.tangent.thickness, 1.15);
  assert.equal(displaySettings.edges.classes.seam.thickness, 1.15);
  assert.equal(displaySettings.edges.classes.seam.opacity, 1);
  assert.equal(displaySettings.edges.classes.degenerate.thickness, 0);
});
