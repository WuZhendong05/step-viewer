export function formatDim(value, { fallbackToRaw = false } = {}) {
  if (value == null || value === "") {
    return "";
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallbackToRaw && typeof value !== "number" ? String(value) : "";
  }
  const normalized = Math.abs(numeric) < 0.005 ? 0 : numeric;
  const text = normalized.toFixed(2).replace(/\.?0+$/, "");
  return text === "-0" || !text ? "0" : text;
}
