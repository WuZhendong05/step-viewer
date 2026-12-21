// 测量 3D 尺寸标尺与特征捕捉的屏幕空间叠加层。
//
// 底层 SVG (pointer-events-none) 画捕捉符号、轴线、尺寸线与箭头；
// 上层 HTML 药丸标签清晰可读，点击可直接选中对应测量条目。

import { MEASUREMENT_SNAP_KIND } from "cadjs/lib/viewer/measurementMath";

const MEASURE_ARROW_ID = "cadMeasureDimArrow";
const MEASURE_ARROW_ACTIVE_ID = "cadMeasureDimArrowActive";

const COLOR_DEFAULT = "#0EA5E9"; // 工程青，区别于高亮蓝(#4f9dff)与包围盒琥珀(#BA7517)
const COLOR_ACTIVE = "#F97316";  // 选中态橙色
const COLOR_PREVIEW = "#38BDF8";
const COLOR_SNAP = "#10B981";    // 捕捉/端点球/交线/原点高亮绿
const AXIS_COLORS = Object.freeze({
  x: "var(--ui-axis-x, #dc2626)", // 红 dx（与世界/摆正坐标系统一工程色）
  y: "var(--ui-axis-y, #16a34a)", // 绿 dy
  z: "var(--ui-axis-z, #2563eb)"  // 蓝 dz
});

function SnapGlyph({ marker, color }) {
  if (!marker) {
    return null;
  }
  const { x, y, snapKind } = marker;
  if (snapKind === MEASUREMENT_SNAP_KIND.ENDPOINT || snapKind === MEASUREMENT_SNAP_KIND.MESH_VERTEX) {
    return (
      <rect
        x={x - 4.5}
        y={y - 4.5}
        width={9}
        height={9}
        fill="none"
        stroke={color}
        strokeWidth={2.1}
      />
    );
  }
  if (snapKind === MEASUREMENT_SNAP_KIND.CENTER) {
    return (
      <g stroke={color} strokeWidth={1.9} fill="none">
        <circle cx={x} cy={y} r={5.5} />
        <line x1={x - 9} y1={y} x2={x + 9} y2={y} />
        <line x1={x} y1={y - 9} x2={x} y2={y + 9} />
      </g>
    );
  }
  if (snapKind === MEASUREMENT_SNAP_KIND.MIDPOINT) {
    return (
      <polygon
        points={`${x},${y - 6} ${x + 6},${y} ${x},${y + 6} ${x - 6},${y}`}
        fill="none"
        stroke={color}
        strokeWidth={2.1}
      />
    );
  }
  return (
    <circle
      cx={x}
      cy={y}
      r={4.5}
      fill={color}
      fillOpacity={0.22}
      stroke={color}
      strokeWidth={2.1}
    />
  );
}

function MeasurementSvgItem({ item }) {
  if (!item) {
    return null;
  }
  const stroke = item.isPreview
    ? COLOR_PREVIEW
    : item.active
      ? COLOR_ACTIVE
      : COLOR_DEFAULT;
  const arrowId = item.active ? MEASURE_ARROW_ACTIVE_ID : MEASURE_ARROW_ID;
  const dash = item.isPreview ? "5 4" : undefined;

  return (
    <g>
      {item.axisLine ? (
        <line
          x1={item.axisLine.ax}
          y1={item.axisLine.ay}
          x2={item.axisLine.bx}
          y2={item.axisLine.by}
          stroke={stroke}
          strokeOpacity={0.62}
          strokeWidth={1.4}
          strokeDasharray="6 3 2 3"
        />
      ) : null}

      {item.centerMarkers?.map((pt, index) => (
        <g key={`c-${index}`} stroke={stroke} strokeWidth={1.5} strokeOpacity={0.88}>
          <line x1={pt.x - 5} y1={pt.y} x2={pt.x + 5} y2={pt.y} />
          <line x1={pt.x} y1={pt.y - 5} x2={pt.x} y2={pt.y + 5} />
        </g>
      ))}

      {/* MISUMI meviy 风格：红(dx)/绿(dy)/蓝(dz) 正交轴向分量折线 */}
      {item.componentLines?.map((seg, index) => (
        <g key={`comp-${index}`}>
          <line
            x1={seg.ax}
            y1={seg.ay}
            x2={seg.bx}
            y2={seg.by}
            stroke={AXIS_COLORS[seg.axis] || stroke}
            strokeWidth={item.active ? 2.4 : 1.9}
            strokeOpacity={item.isPreview ? 0.78 : 0.94}
            strokeDasharray={item.isPreview ? "4 3" : undefined}
          />
          <circle cx={seg.bx} cy={seg.by} r={2.5} fill={AXIS_COLORS[seg.axis] || stroke} />
        </g>
      ))}

      {/* MISUMI meviy 风格：两相交平面绿色交线 + 两端绿色圆球 */}
      {item.intersectionLine ? (
        <g>
          <line
            x1={item.intersectionLine.ax}
            y1={item.intersectionLine.ay}
            x2={item.intersectionLine.bx}
            y2={item.intersectionLine.by}
            stroke={COLOR_SNAP}
            strokeWidth={item.active ? 3.2 : 2.6}
          />
          <circle cx={item.intersectionLine.ax} cy={item.intersectionLine.ay} r={4.5} fill={COLOR_SNAP} stroke="#ffffff" strokeWidth={1.3} />
          <circle cx={item.intersectionLine.bx} cy={item.intersectionLine.by} r={4.5} fill={COLOR_SNAP} stroke="#ffffff" strokeWidth={1.3} />
        </g>
      ) : null}

      {item.line ? (
        <>
          <line
            x1={item.line.ax}
            y1={item.line.ay}
            x2={item.line.bx}
            y2={item.line.by}
            stroke={stroke}
            strokeWidth={item.active ? 2.8 : 2.2}
            strokeDasharray={dash}
            markerStart={item.line.lengthPx >= 20 ? `url(#${arrowId})` : undefined}
            markerEnd={item.line.lengthPx >= 20 ? `url(#${arrowId})` : undefined}
          />
          <circle
            cx={item.line.ax}
            cy={item.line.ay}
            r={item.mode === "single" && item.kind === "length" ? 4.5 : 3.8}
            fill={item.mode === "single" && item.kind === "length" ? COLOR_SNAP : stroke}
            stroke="#ffffff"
            strokeWidth={1.2}
          />
          <circle
            cx={item.line.bx}
            cy={item.line.by}
            r={item.mode === "single" && item.kind === "length" ? 4.5 : 3.8}
            fill={item.mode === "single" && item.kind === "length" ? COLOR_SNAP : stroke}
            stroke="#ffffff"
            strokeWidth={1.2}
          />
        </>
      ) : null}

      {item.pointMarker ? (
        <circle
          cx={item.pointMarker.x}
          cy={item.pointMarker.y}
          r={4}
          fill={stroke}
          stroke="#ffffff"
          strokeWidth={1.2}
        />
      ) : null}
    </g>
  );
}

export default function MeasurementOverlay({
  overlay,
  interactive = true,
  onSelectMeasurement
}) {
  if (!overlay) {
    return null;
  }
  const allItems = [
    ...(overlay.items || []),
    ...(overlay.previewItem ? [overlay.previewItem] : [])
  ];

  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none">
      <svg
        className="h-full w-full"
        viewBox={`0 0 ${overlay.width} ${overlay.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <marker
            id={MEASURE_ARROW_ID}
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M0 1.5L10 5L0 8.5Z" fill={COLOR_DEFAULT} />
          </marker>
          <marker
            id={MEASURE_ARROW_ACTIVE_ID}
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M0 1.5L10 5L0 8.5Z" fill={COLOR_ACTIVE} />
          </marker>
        </defs>

        {allItems.map((item) => (
          <MeasurementSvgItem key={item.id} item={item} />
        ))}

        {/* 测量模式下标记零件基准原点 (0,0,0) */}
        {overlay.originMarker ? (
          <g>
            <circle
              cx={overlay.originMarker.x}
              cy={overlay.originMarker.y}
              r={4.5}
              fill={COLOR_SNAP}
              fillOpacity={0.9}
              stroke="#ffffff"
              strokeWidth={1.4}
            />
          </g>
        ) : null}

        <SnapGlyph marker={overlay.pendingMarker} color={COLOR_ACTIVE} />
        <SnapGlyph marker={overlay.hoverMarker} color={COLOR_SNAP} />
      </svg>

      {/* 红/绿/蓝正交分量小标签（仅当前选中或预览测量且线段足够长时展示，避免拥挤） */}
      {allItems.map((item) => (
        (item.active || item.isPreview)
          ? (item.componentLines || []).map((seg, idx) => (
            seg.lengthPx >= 28 ? (
              <span
                key={`clbl-${item.id}-${idx}`}
                style={{
                  left: `${seg.labelX}px`,
                  top: `${seg.labelY}px`,
                  transform: "translate(-50%, -50%)",
                  color: AXIS_COLORS[seg.axis] || COLOR_DEFAULT
                }}
                className="pointer-events-none absolute whitespace-nowrap rounded-[4px] border border-[var(--ui-float-border)]/70 bg-[var(--ui-glass-surface)]/92 px-1 py-0.5 font-mono text-[10px] font-semibold leading-none shadow-xs"
              >
                {seg.text}
              </span>
            ) : null
          ))
          : null
      ))}

      {/* 尺寸标签胶囊 */}
      {allItems.map((item) => {
        const clickable = interactive && !item.isPreview && typeof onSelectMeasurement === "function";
        return item.label?.text ? (
          <button
            key={`lbl-${item.id}`}
            type="button"
            disabled={!clickable}
            tabIndex={clickable ? 0 : -1}
            onClick={(event) => {
              if (!clickable) {
                return;
              }
              event.stopPropagation();
              onSelectMeasurement?.(item.id);
            }}
            style={{
              left: `${item.label.x}px`,
              top: `${item.label.y}px`,
              transform: "translate(-50%, -50%)"
            }}
            className={`absolute whitespace-nowrap rounded-[5px] px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-tight shadow-sm transition ${
              item.isPreview
                ? "pointer-events-none border border-sky-400/70 bg-[var(--ui-glass-surface)]/92 text-sky-600 dark:text-sky-300"
                : item.active
                  ? `${clickable ? "pointer-events-auto cursor-pointer" : "pointer-events-none"} border border-orange-500 bg-orange-500 text-white`
                  : clickable
                    ? "pointer-events-auto cursor-pointer border border-sky-500/60 bg-[var(--ui-glass-surface)]/95 text-foreground hover:border-orange-500 hover:bg-orange-500/10"
                    : "pointer-events-none border border-sky-500/60 bg-[var(--ui-glass-surface)]/95 text-foreground"
            }`}
          >
            {item.label.text}
          </button>
        ) : null;
      })}

      {/* 光标捕捉徽章 */}
      {overlay.hoverMarker?.badgeText ? (
        <div
          style={{
            left: `${overlay.hoverMarker.x + 12}px`,
            top: `${overlay.hoverMarker.y - 14}px`
          }}
          className="pointer-events-none absolute rounded-[4px] bg-emerald-600/92 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white shadow-sm"
        >
          {overlay.hoverMarker.badgeText}
        </div>
      ) : null}
    </div>
  );
}
