export const LIGHT_COLOR_SCHEME_ID = "light";
export const DARK_COLOR_SCHEME_ID = "dark";

export function applyColorSchemeToDocument(colorSchemeId, root = document.documentElement) {
  if (!root) {
    return;
  }

  const resolvedMode =
    String(colorSchemeId || "").trim().toLowerCase() === DARK_COLOR_SCHEME_ID
      ? DARK_COLOR_SCHEME_ID
      : LIGHT_COLOR_SCHEME_ID;

  root.dataset.themePreference = resolvedMode;
  root.dataset.theme = resolvedMode;
  root.classList.toggle("dark", resolvedMode === DARK_COLOR_SCHEME_ID);
  root.style.colorScheme = resolvedMode;
}
