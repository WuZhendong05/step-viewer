import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, SquareMousePointer } from "lucide-react";
import { cn } from "@/ui/utils";
import { FILE_SHEET_SECTION_IDS } from "@/workbench/fileSheetSections";
import { Button } from "../ui/button";

// A selected "element" is either a topology reference (face / edge / solid,
// carrying reference.pickData) or an assembly node (component / subassembly).
// All values below come straight off the selection objects — no extra geometry
// work — mirroring the per-selection readouts in Onshape / Fusion / SolidWorks.

const SELECTOR_TYPE_LABELS = Object.freeze({
  face: "面",
  edge: "边",
  shape: "实体",
  occurrence: "组件"
});

const SURFACE_LABELS = Object.freeze({
  plane: "平面",
  cylinder: "圆柱面",
  cone: "圆锥面",
  sphere: "球面",
  torus: "圆环面",
  spline: "自由曲面",
  bspline: "自由曲面",
  nurbs: "自由曲面"
});

const CURVE_LABELS = Object.freeze({
  line: "直线",
  circle: "圆",
  arc: "圆弧",
  ellipse: "椭圆",
  spline: "样条曲线",
  bspline: "样条曲线"
});

// Onshape-style axis colour coding for coordinate triples (aligned with global engineering axes).
export const REFERENCE_AXES = Object.freeze([
  { key: "X", className: "text-red-600 dark:text-red-400" },
  { key: "Y", className: "text-green-600 dark:text-green-400" },
  { key: "Z", className: "text-blue-600 dark:text-blue-400" }
]);
const AXES = REFERENCE_AXES;

const SUMMARY_PATTERN = /^(.*?)\s+(area|length|volume)\s*=\s*([-\d.eE+]+)\s*$/;

function titleCase(value) {
  const text = String(value || "").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

export function formatReferenceNumber(value, digits = 2) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return "—";
  }
  return numeric.toLocaleString(undefined, { maximumFractionDigits: digits });
}
const formatNumber = formatReferenceNumber;

function parseSummary(summary) {
  const text = String(summary || "").trim();
  const match = text.match(SUMMARY_PATTERN);
  if (match) {
    return { subtype: match[1].trim(), measureKey: match[2], measureValue: Number(match[3]) };
  }
  return { subtype: text, measureKey: null, measureValue: null };
}

function readBbox(source) {
  const bbox = source?.bbox || source?.boundingBox || null;
  const min = Array.isArray(bbox?.min) ? bbox.min : null;
  const max = Array.isArray(bbox?.max) ? bbox.max : null;
  if (!min || !max) {
    return null;
  }
  const dims = [0, 1, 2].map((axis) => Math.abs((Number(max[axis]) || 0) - (Number(min[axis]) || 0)));
  const center = [0, 1, 2].map((axis) => ((Number(min[axis]) || 0) + (Number(max[axis]) || 0)) / 2);
  return dims.some((value) => value > 1e-9) ? { dims, center } : null;
}

function radiusFromParams(params) {
  if (!params || typeof params !== "object") {
    return null;
  }
  const candidate = params.radius ?? params.radius1 ?? params.majorRadius ?? params.minorRadius;
  const numeric = Number(candidate);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function isPartNode(item) {
  return Boolean(item) && !item.pickData && (item.nodeType || Array.isArray(item.children));
}

// 统一提取选中拓扑/组件的核心与次要属性，供左侧 StepReferenceSection 与左下角极简浮卡复用。
export function extractStepReferenceDetail(item) {
  if (!item) {
    return null;
  }
  if (isPartNode(item)) {
    const isAssembly =
      String(item.nodeType || "").trim() === "assembly" ||
      (Array.isArray(item.children) && item.children.length > 0);
    const name = String(item.name || item.displayName || "").trim();
    const selector = String(item.displaySelector || item.occurrenceId || item.id || "").trim();
    const partCount = Array.isArray(item.leafPartIds)
      ? item.leafPartIds.length
      : Array.isArray(item.children)
        ? item.children.length
        : 0;
    const box = readBbox(item);
    return {
      kind: "part",
      isAssembly,
      typeLabel: isAssembly ? "子装配体" : "组件",
      subtitle: name || (isAssembly ? "子装配体" : "组件"),
      selector,
      partCount: isAssembly && partCount > 0 ? partCount : null,
      measureLabel: null,
      measureValue: null,
      measureUnit: "",
      radius: null,
      dims: box?.dims || null,
      center: box?.center || null,
      normal: null,
      component: "",
      path: selector
    };
  }

  const pick = item.pickData || {};
  const type = item.selectorType;
  const parsed = parseSummary(item.summary);
  let subtype = "";
  if (type === "face") {
    subtype = SURFACE_LABELS[pick.surfaceType] || titleCase(pick.surfaceType || parsed.subtype);
  } else if (type === "edge") {
    subtype = CURVE_LABELS[parsed.subtype] || titleCase(parsed.subtype);
  } else {
    subtype = titleCase(pick.kind || parsed.subtype);
  }
  const box = readBbox(pick);
  const radius = radiusFromParams(pick.params);
  const measureLabel = parsed.measureKey === "area"
    ? "面积"
    : parsed.measureKey === "length"
      ? "长度"
      : parsed.measureKey === "volume"
        ? "体积"
        : null;
  const measureUnit = parsed.measureKey === "area" ? "mm²" : parsed.measureKey === "volume" ? "mm³" : "mm";
  const center = Array.isArray(pick.center) ? pick.center : (box?.center || null);
  const normal = Array.isArray(pick.normal) ? pick.normal : null;
  const component = String(pick.sourceName || pick.name || item.occurrenceId || "").trim();
  const selector = String(item.displaySelector || item.normalizedSelector || "").trim();

  return {
    kind: "topology",
    selectorType: type,
    surfaceType: pick.surfaceType || "",
    typeLabel: SELECTOR_TYPE_LABELS[type] || "引用",
    subtitle: subtype || SELECTOR_TYPE_LABELS[type] || "引用",
    selector,
    partCount: null,
    measureLabel: measureLabel && Number.isFinite(parsed.measureValue) ? measureLabel : null,
    measureValue: measureLabel && Number.isFinite(parsed.measureValue) ? parsed.measureValue : null,
    measureUnit,
    radius,
    dims: box?.dims || null,
    center,
    normal,
    component,
    path: ""
  };
}

function DetailHeader({ typeLabel, subtitle, selector }) {
  return (
    <>
      <div className="flex items-center gap-2 px-2 pb-1.5 pt-1">
        {subtitle ? (
          <span className="min-w-0 truncate text-[14px] font-medium text-sidebar-foreground">{subtitle}</span>
        ) : null}
        <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[12px] leading-none text-muted-foreground">
          {typeLabel}
        </span>
        {selector ? (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1">
            <code className="max-w-[8rem] truncate rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[12px] leading-none text-muted-foreground">
              {selector}
            </code>
          </span>
        ) : null}
      </div>
      <div className="mx-2 h-px bg-sidebar-border/60" />
    </>
  );
}

// Label-column rows keep the value next to its label instead of pushing it to
// the far edge, so the readout scans top-to-bottom.
function InfoRow({ label, children }) {
  return (
    <div className="flex items-baseline gap-3 px-2 py-1">
      <span className="w-[4.5rem] shrink-0 text-[13.5px] text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 text-[14px] text-sidebar-foreground">{children}</div>
    </div>
  );
}

function MonoValue({ children }) {
  return <span className="font-mono tabular-nums">{children}</span>;
}

function CoordValue({ vector, digits = 2 }) {
  const values = Array.isArray(vector) ? vector : [];
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 font-mono tabular-nums">
      {AXES.map((axis, index) => (
        <span key={axis.key} className="inline-flex items-baseline gap-1">
          <span className={cn("text-[11px] font-semibold", axis.className)}>{axis.key}</span>
          <span>{formatNumber(values[index], digits)}</span>
        </span>
      ))}
    </span>
  );
}

function TopologyDetail({ reference }) {
  const pick = reference.pickData || {};
  const type = reference.selectorType;
  const parsed = parseSummary(reference.summary);
  let subtype = "";
  if (type === "face") {
    subtype = SURFACE_LABELS[pick.surfaceType] || titleCase(pick.surfaceType || parsed.subtype);
  } else if (type === "edge") {
    subtype = CURVE_LABELS[parsed.subtype] || titleCase(parsed.subtype);
  } else {
    subtype = titleCase(pick.kind || parsed.subtype);
  }
  const box = readBbox(pick);
  const radius = radiusFromParams(pick.params);
  const measureLabel = parsed.measureKey === "area"
    ? "面积"
    : parsed.measureKey === "length"
      ? "长度"
      : parsed.measureKey === "volume"
        ? "体积"
        : null;
  const measureUnit = parsed.measureKey === "area" ? "mm²" : parsed.measureKey === "volume" ? "mm³" : "mm";
  const center = Array.isArray(pick.center) ? pick.center : box?.center;
  const component = String(pick.sourceName || pick.name || reference.occurrenceId || "").trim();

  return (
    <div className="flex min-w-0 flex-col">
      <DetailHeader
        typeLabel={SELECTOR_TYPE_LABELS[type] || "引用"}
        subtitle={subtype}
        selector={String(reference.displaySelector || reference.normalizedSelector || "").trim()}
      />
      <div className="flex flex-col py-0.5">
        {measureLabel && Number.isFinite(parsed.measureValue) ? (
          <InfoRow label={measureLabel}>
            <MonoValue>{`${formatNumber(parsed.measureValue)}\u00A0${measureUnit}`}</MonoValue>
          </InfoRow>
        ) : null}
        {radius != null ? (
          <InfoRow label="半径"><MonoValue>{`${formatNumber(radius)}\u00A0mm`}</MonoValue></InfoRow>
        ) : null}
        {box ? (
          <InfoRow label="尺寸">
            <MonoValue>{`${formatNumber(box.dims[0])} × ${formatNumber(box.dims[1])} × ${formatNumber(box.dims[2])}\u00A0mm`}</MonoValue>
          </InfoRow>
        ) : null}
        {Array.isArray(center) ? (
          <InfoRow label="中心"><CoordValue vector={center} /></InfoRow>
        ) : null}
        {Array.isArray(pick.normal) ? (
          <InfoRow label="法向"><CoordValue vector={pick.normal} digits={3} /></InfoRow>
        ) : null}
        {component ? <InfoRow label="所属组件">{component}</InfoRow> : null}
      </div>
    </div>
  );
}

function PartDetail({ node }) {
  const isAssembly =
    String(node.nodeType || "").trim() === "assembly" ||
    (Array.isArray(node.children) && node.children.length > 0);
  const name = String(node.name || node.displayName || "").trim();
  const selector = String(node.displaySelector || node.occurrenceId || node.id || "").trim();
  const partCount = Array.isArray(node.leafPartIds)
    ? node.leafPartIds.length
    : Array.isArray(node.children)
      ? node.children.length
      : 0;
  const box = readBbox(node);

  return (
    <div className="flex min-w-0 flex-col">
      <DetailHeader
        typeLabel={isAssembly ? "子装配体" : "组件"}
        subtitle={name}
        selector={selector}
      />
      <div className="flex flex-col py-0.5">
        {isAssembly && partCount > 0 ? (
          <InfoRow label="部件数"><MonoValue>{formatNumber(partCount, 0)}</MonoValue></InfoRow>
        ) : null}
        {box ? (
          <InfoRow label="尺寸">
            <MonoValue>{`${formatNumber(box.dims[0])} × ${formatNumber(box.dims[1])} × ${formatNumber(box.dims[2])}\u00A0mm`}</MonoValue>
          </InfoRow>
        ) : null}
        {box ? <InfoRow label="中心"><CoordValue vector={box.center} /></InfoRow> : null}
        {selector ? <InfoRow label="路径">{selector}</InfoRow> : null}
      </div>
    </div>
  );
}

function ElementDetail({ item }) {
  if (!item) {
    return null;
  }
  return isPartNode(item) ? <PartDetail node={item} /> : <TopologyDetail reference={item} />;
}

function itemKey(item) {
  return String(item?.id || item?.occurrenceId || item?.displaySelector || "").trim();
}

export function StepReferenceSection({ references = [] }) {
  const items = Array.isArray(references) ? references.filter(Boolean) : [];
  const count = items.length;
  const idsKey = items.map(itemKey).join("|");
  const [index, setIndex] = useState(0);

  // When the selection set changes, jump to the most recently added element.
  useEffect(() => {
    setIndex(count > 0 ? count - 1 : 0);
  }, [idsKey, count]);

  if (!count) {
    return (
      <div className="flex min-h-[4.5rem] flex-col items-center justify-center gap-1.5 px-4 py-5 text-center">
        <SquareMousePointer className="size-4 text-muted-foreground/45" strokeWidth={1.5} aria-hidden="true" />
        <p className="text-[13px] text-muted-foreground">点选模型面或边查看几何属性</p>
      </div>
    );
  }

  const safeIndex = Math.min(Math.max(index, 0), count - 1);

  return (
    <div className="flex min-w-0 flex-col pb-2">
      {count > 1 ? (
        <div className="flex items-center justify-between gap-2 border-b border-sidebar-border/60 px-2 py-1">
          <span className="text-[13px] text-muted-foreground">{`已选 ${count} 项`}</span>
          <div className="inline-flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5 text-muted-foreground hover:text-foreground"
              aria-label="上一项"
              title="上一项"
              onClick={() => setIndex((current) => (current - 1 + count) % count)}
            >
              <ChevronLeft className="size-3.5" strokeWidth={2} aria-hidden="true" />
            </Button>
            <span role="status" className="min-w-[2.75rem] text-center font-mono text-[13px] tabular-nums text-sidebar-foreground">
              {safeIndex + 1} / {count}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5 text-muted-foreground hover:text-foreground"
              aria-label="下一项"
              title="下一项"
              onClick={() => setIndex((current) => (current + 1) % count)}
            >
              <ChevronRight className="size-3.5" strokeWidth={2} aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}
      <ElementDetail item={items[safeIndex]} />
    </div>
  );
}

export function buildStepReferenceTab({ references = [] } = {}) {
  const count = Array.isArray(references) ? references.filter(Boolean).length : 0;
  return {
    id: FILE_SHEET_SECTION_IDS.STEP_REFERENCE,
    title: (
      <span className="flex min-w-0 items-center gap-1.5">
        <span>参考信息</span>
        {count > 1 ? (
          <span className="rounded-full bg-accent px-1.5 text-[11.5px] font-medium tabular-nums text-accent-foreground">
            {count}
          </span>
        ) : null}
      </span>
    ),
    content: <StepReferenceSection references={references} />
  };
}
