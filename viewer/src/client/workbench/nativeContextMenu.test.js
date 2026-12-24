import assert from "node:assert/strict";
import test from "node:test";

import {
  isEditableContextMenuTarget,
  shouldAllowNativeContextMenu
} from "./nativeContextMenu.js";

function makeElement(tagName, { attrs = {}, parentElement = null, isContentEditable = false, dataset = {} } = {}) {
  return {
    nodeType: 1,
    tagName: String(tagName || "DIV").toUpperCase(),
    parentElement,
    isContentEditable,
    dataset,
    type: attrs.type ?? "",
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    }
  };
}

function makeSelection({
  text = "",
  isCollapsed = false,
  rects = [],
  anchorNode = null,
  focusNode = null
} = {}) {
  return {
    isCollapsed,
    rangeCount: rects.length ? 1 : 0,
    anchorNode,
    focusNode,
    toString: () => text,
    getRangeAt: () => ({
      getClientRects: () => rects
    })
  };
}

test("allows native context menu on text-like inputs, textareas, contenteditable, and explicit opt-in", () => {
  assert.equal(isEditableContextMenuTarget(makeElement("input", { attrs: { type: "text" } })), true);
  assert.equal(isEditableContextMenuTarget(makeElement("input", { attrs: { type: "search" } })), true);
  assert.equal(isEditableContextMenuTarget(makeElement("input", { attrs: { type: "number" } })), true);
  assert.equal(isEditableContextMenuTarget(makeElement("input")), true);
  assert.equal(isEditableContextMenuTarget(makeElement("textarea")), true);

  const editableHost = makeElement("div", { isContentEditable: true });
  const editableChild = makeElement("span", { parentElement: editableHost });
  assert.equal(isEditableContextMenuTarget(editableChild), true);

  const optInHost = makeElement("div", { attrs: { "data-allow-native-context-menu": "true" } });
  const optInText = { nodeType: 3, parentElement: optInHost };
  assert.equal(isEditableContextMenuTarget(optInText), true);
});

test("blocks native context menu on non-text inputs, buttons, and normal panels", () => {
  assert.equal(isEditableContextMenuTarget(makeElement("input", { attrs: { type: "range" } })), false);
  assert.equal(isEditableContextMenuTarget(makeElement("input", { attrs: { type: "checkbox" } })), false);
  assert.equal(isEditableContextMenuTarget(makeElement("input", { attrs: { type: "button" } })), false);
  assert.equal(isEditableContextMenuTarget(makeElement("button")), false);
  assert.equal(isEditableContextMenuTarget(makeElement("div")), false);
  assert.equal(shouldAllowNativeContextMenu({ target: makeElement("button"), clientX: 50, clientY: 50 }, { selection: null }), false);
});

test("allows native context menu only when right-clicking directly on an active non-empty text selection", () => {
  const label = makeElement("span");
  const unrelatedButton = makeElement("button");
  const selection = makeSelection({
    text: "123.45 mm",
    isCollapsed: false,
    rects: [{ left: 100, top: 200, right: 180, bottom: 220, width: 80, height: 20 }],
    anchorNode: { nodeType: 3, parentElement: label },
    focusNode: { nodeType: 3, parentElement: label }
  });

  // Right-click inside selected text rect -> allow native Copy menu
  assert.equal(
    shouldAllowNativeContextMenu({ target: label, clientX: 120, clientY: 210 }, { selection }),
    true
  );

  // Right-click elsewhere on the page while a stale selection exists -> block native menu
  assert.equal(
    shouldAllowNativeContextMenu({ target: unrelatedButton, clientX: 400, clientY: 30 }, { selection }),
    false
  );

  // Collapsed or whitespace-only selection -> block native menu
  const emptySelection = makeSelection({
    text: "   ",
    isCollapsed: false,
    rects: [{ left: 100, top: 200, right: 180, bottom: 220, width: 80, height: 20 }],
    anchorNode: label
  });
  assert.equal(
    shouldAllowNativeContextMenu({ target: label, clientX: 120, clientY: 210 }, { selection: emptySelection }),
    false
  );
});

test("keyboard context menu invocation (0,0) allows menu on selected text endpoint but not on document root", () => {
  const textSpan = makeElement("span");
  const textNode = { nodeType: 3, parentElement: textSpan };
  const htmlRoot = makeElement("html");
  const selection = makeSelection({
    text: "Part_01",
    isCollapsed: false,
    rects: [{ left: 10, top: 10, right: 80, bottom: 24, width: 70, height: 14 }],
    anchorNode: textNode,
    focusNode: textNode
  });

  assert.equal(
    shouldAllowNativeContextMenu({ target: textSpan, clientX: 0, clientY: 0 }, { selection }),
    true
  );
  assert.equal(
    shouldAllowNativeContextMenu({ target: htmlRoot, clientX: 0, clientY: 0 }, { selection }),
    false
  );
});
