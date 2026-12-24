const NATIVE_CONTEXT_MENU_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week"
]);

const SELECTION_HIT_TOLERANCE_PX = 2;

function elementFromTarget(target) {
  if (!target || typeof target !== "object") {
    return null;
  }
  if (target.nodeType === 3) {
    return target.parentElement || target.parentNode || null;
  }
  return target;
}

function readAttr(element, name) {
  if (!element || typeof element.getAttribute !== "function") {
    return null;
  }
  return element.getAttribute(name);
}

function isEditableElement(element) {
  if (!element || typeof element !== "object") {
    return false;
  }
  const tagName = String(element.tagName || "").trim().toUpperCase();
  if (tagName === "TEXTAREA") {
    return true;
  }
  if (tagName === "INPUT") {
    const rawType = readAttr(element, "type") ?? element.type ?? "";
    const inputType = String(rawType).trim().toLowerCase();
    return NATIVE_CONTEXT_MENU_INPUT_TYPES.has(inputType);
  }
  if (element.isContentEditable === true) {
    return true;
  }
  const contentEditableAttr = readAttr(element, "contenteditable");
  if (contentEditableAttr !== null) {
    const normalized = String(contentEditableAttr).trim().toLowerCase();
    if (normalized === "" || normalized === "true" || normalized === "plaintext-only") {
      return true;
    }
  }
  const roleAttr = String(readAttr(element, "role") ?? element.role ?? "").trim().toLowerCase();
  if (roleAttr === "textbox") {
    return true;
  }
  const allowNativeAttr = readAttr(element, "data-allow-native-context-menu");
  if (allowNativeAttr === "true" || element.dataset?.allowNativeContextMenu === "true") {
    return true;
  }
  return false;
}

export function isEditableContextMenuTarget(target) {
  let current = elementFromTarget(target);
  while (current) {
    if (isEditableElement(current)) {
      return true;
    }
    current = current.parentElement || null;
  }
  return false;
}

function pointHitsSelectionRects(selection, clientX, clientY, tolerancePx = SELECTION_HIT_TOLERANCE_PX) {
  const rangeCount = Number(selection?.rangeCount) || 0;
  let hasMeasuredRect = false;
  for (let index = 0; index < rangeCount; index += 1) {
    const range = selection.getRangeAt?.(index);
    const rects = range?.getClientRects?.();
    if (!rects || !rects.length) {
      continue;
    }
    for (const rect of rects) {
      const width = Number(rect?.width) || 0;
      const height = Number(rect?.height) || 0;
      if (width <= 0 && height <= 0) {
        continue;
      }
      hasMeasuredRect = true;
      if (
        clientX >= rect.left - tolerancePx &&
        clientX <= rect.right + tolerancePx &&
        clientY >= rect.top - tolerancePx &&
        clientY <= rect.bottom + tolerancePx
      ) {
        return { matched: true, hasMeasuredRect: true };
      }
    }
  }
  return { matched: false, hasMeasuredRect };
}

function isTargetRelatedToSelectionEndpoint(target, selection) {
  if (!target || !selection) {
    return false;
  }
  const targetElement = elementFromTarget(target);
  const endpoints = [selection.anchorNode, selection.focusNode].filter(Boolean);
  for (const node of endpoints) {
    if (node === target || node === targetElement) {
      return true;
    }
    const nodeElement = elementFromTarget(node);
    if (nodeElement && (nodeElement === target || nodeElement === targetElement)) {
      return true;
    }
  }
  return false;
}

export function isSelectionContextMenuTarget(target, selection, event = null) {
  if (!selection || selection.isCollapsed) {
    return false;
  }
  const selectedText = String(selection.toString?.() || "").trim();
  if (!selectedText) {
    return false;
  }
  const clientX = Number(event?.clientX);
  const clientY = Number(event?.clientY);
  const hasPointerCoords = Number.isFinite(clientX) && Number.isFinite(clientY) && (clientX !== 0 || clientY !== 0);
  if (hasPointerCoords) {
    const rectHit = pointHitsSelectionRects(selection, clientX, clientY);
    if (rectHit.hasMeasuredRect) {
      return rectHit.matched;
    }
  }
  return isTargetRelatedToSelectionEndpoint(target, selection);
}

export function shouldAllowNativeContextMenu(event, { selection } = {}) {
  if (!event) {
    return false;
  }
  if (isEditableContextMenuTarget(event.target)) {
    return true;
  }
  const activeSelection = selection !== undefined
    ? selection
    : (typeof window !== "undefined" ? window.getSelection?.() : null);
  return isSelectionContextMenuTarget(event.target, activeSelection, event);
}
