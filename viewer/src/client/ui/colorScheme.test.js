import assert from "node:assert/strict";
import test from "node:test";

import {
  applyColorSchemeToDocument,
  DARK_COLOR_SCHEME_ID,
  LIGHT_COLOR_SCHEME_ID
} from "./colorScheme.js";

function createMockRoot() {
  const classes = new Set();
  return {
    dataset: {},
    style: {},
    classes,
    classList: {
      toggle(name, force) {
        if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      }
    }
  };
}

test("applyColorSchemeToDocument toggles light and dark document attributes", () => {
  const root = createMockRoot();

  applyColorSchemeToDocument(DARK_COLOR_SCHEME_ID, root);
  assert.equal(root.dataset.theme, DARK_COLOR_SCHEME_ID);
  assert.equal(root.dataset.themePreference, DARK_COLOR_SCHEME_ID);
  assert.equal(root.style.colorScheme, DARK_COLOR_SCHEME_ID);
  assert.equal(root.classes.has("dark"), true);

  applyColorSchemeToDocument(LIGHT_COLOR_SCHEME_ID, root);
  assert.equal(root.dataset.theme, LIGHT_COLOR_SCHEME_ID);
  assert.equal(root.dataset.themePreference, LIGHT_COLOR_SCHEME_ID);
  assert.equal(root.style.colorScheme, LIGHT_COLOR_SCHEME_ID);
  assert.equal(root.classes.has("dark"), false);

  applyColorSchemeToDocument("unknown", root);
  assert.equal(root.dataset.theme, LIGHT_COLOR_SCHEME_ID);
});
