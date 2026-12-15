import { useMemo } from "react";
import { Slider } from "../ui/slider";
import {
  normalizeDisplaySettings,
  normalizeExplodedViewSettings
} from "cadjs/lib/displaySettings";
import {
  DISPLAY_MODE_OPTIONS
} from "../viewer/DisplayModeOptions";
import {
  buildStepClipPatch,
  clipAxisBounds,
  clipAxisPosition,
  DEFAULT_STEP_CLIP_SETTINGS,
  normalizeStepClipSettings
} from "cadjs/lib/viewer/clipPlane";
import { FILE_SHEET_SECTION_IDS } from "@/workbench/fileSheetSections";
import {
  FILE_SHEET_PRECISION_SLIDER_CLASSES,
  FileSheetSelectRow,
  FileSheetSliderField,
  FileSheetSubsection,
  parseFileSheetNumberInput
} from "./FileSheet";

const precisionSliderClasses = FILE_SHEET_PRECISION_SLIDER_CLASSES;
const AXIS_OPTIONS = Object.freeze(["x", "y", "z"]);

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function formatMm(value) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) {
    return "0";
  }
  if (Math.abs(numericValue) >= 100) {
    return numericValue.toFixed(0);
  }
  if (Math.abs(numericValue) >= 10) {
    return numericValue.toFixed(1);
  }
  return numericValue.toFixed(2);
}

function ControlSubsection({
  title,
  toggle = null,
  trailing = null,
  children,
  className,
  hideFirstSeparator = true
}) {
  return (
    <FileSheetSubsection
      title={title}
      trailing={toggle || trailing}
      className={className}
      hideFirstSeparator={hideFirstSeparator}
    >
      {children}
    </FileSheetSubsection>
  );
}

// How many parts the exploded view could move, from the mesh-data part list
// (parts with bounds and a real id — the same gate the layout applies).
function explodablePartCount(meshData) {
  const parts = Array.isArray(meshData?.parts) ? meshData.parts : [];
  return parts.filter((part) => (
    part &&
    (part.bounds || part.sourceBounds) &&
    String(part.id || part.occurrenceId || "").trim()
  )).length;
}

// Clip: slice the STEP model with an axis-aligned section plane. The X/Y/Z
// sliders move the cut. Sliders are disabled until model bounds are known.
function ClipSubsection({
  displaySettings,
  updateDisplaySettings,
  clipBounds = null
}) {
  const clip = useMemo(
    () => normalizeStepClipSettings(displaySettings.clip),
    [displaySettings]
  );
  const setClip = (patch) => {
    updateDisplaySettings?.((current) => {
      const currentSettings = normalizeDisplaySettings(current);
      return { ...currentSettings, clip: buildStepClipPatch(currentSettings.clip, patch) };
    });
  };
  const updateClipAxisOffset = (axis, nextOffset) => {
    const numericOffset = Number(nextOffset);
    const resolvedOffset = Number.isFinite(numericOffset) ? numericOffset : 0;
    setClip({
      axis,
      offset: resolvedOffset,
      offsets: { [axis]: resolvedOffset },
      enabled: resolvedOffset > 0
    });
  };

  return (
    <ControlSubsection title="剖切">
      {AXIS_OPTIONS.map((axis) => {
        const axisOffset = clip.offsets?.[axis] ?? DEFAULT_STEP_CLIP_SETTINGS.offsets[axis];
        const axisSettings = {
          ...clip,
          axis,
          offset: axisOffset,
          offsets: { ...clip.offsets, [axis]: axisOffset }
        };
        const boundsForAxis = clipAxisBounds(clipBounds, axis);
        const axisRange = Math.max(boundsForAxis.max - boundsForAxis.min, 0);
        const clipPosition = clipAxisPosition(clipBounds, axisSettings);
        return (
          <FileSheetSliderField
            key={axis}
            label={axis.toUpperCase()}
            value={`${formatMm(clipPosition)} mm`}
            onValueCommit={(nextValue) => {
              const nextPosition = parseFileSheetNumberInput(nextValue, {
                fallback: clipPosition,
                min: boundsForAxis.min,
                max: boundsForAxis.max
              });
              updateClipAxisOffset(
                axis,
                axisRange > 0 ? (nextPosition - boundsForAxis.min) / axisRange : axisOffset
              );
            }}
            valueInputProps={{
              disabled: !axisRange,
              ariaLabel: `Clip ${axis.toUpperCase()} position`
            }}
          >
            <Slider
              className={precisionSliderClasses}
              value={[axisOffset]}
              min={0}
              max={1}
              step={0.001}
              disabled={!axisRange}
              onValueChange={(value) => {
                const nextOffset = Array.isArray(value) ? value[0] : value;
                updateClipAxisOffset(axis, nextOffset);
              }}
              aria-label={`Clip ${axis.toUpperCase()} axis`}
            />
          </FileSheetSliderField>
        );
      })}
    </ControlSubsection>
  );
}

// Exploded view: one slider, 0% = assembled.
function ExplodedSliderRow({ displaySettings, updateDisplaySettings, explodeMeshData = null }) {
  const exploded = useMemo(
    () => normalizeExplodedViewSettings(displaySettings.exploded),
    [displaySettings]
  );
  const partCount = useMemo(() => explodablePartCount(explodeMeshData), [explodeMeshData]);
  const singlePart = Boolean(explodeMeshData) && partCount <= 1;
  const amount = exploded.enabled ? exploded.amount : 0;
  const amountPercent = Math.round(amount * 100);
  const setAmount = (nextAmount) => {
    const clamped = clamp(nextAmount, 0, 1);
    updateDisplaySettings?.((current) => ({
      ...normalizeDisplaySettings(current),
      exploded: { amount: clamped, enabled: clamped > 0 }
    }));
  };
  return (
    <FileSheetSliderField
      label="爆炸"
      value={`${amountPercent}%`}
      onValueCommit={(nextValue) => {
        setAmount(parseFileSheetNumberInput(nextValue, {
          fallback: amountPercent,
          min: 0,
          max: 100
        }) / 100);
      }}
      valueInputProps={{ disabled: singlePart, ariaLabel: "爆炸程度" }}
    >
      <Slider
        className={precisionSliderClasses}
        value={[amount]}
        min={0}
        max={1}
        step={0.01}
        disabled={singlePart}
        onValueChange={(value) => setAmount(Array.isArray(value) ? value[0] : value)}
        aria-label="爆炸程度"
      />
    </FileSheetSliderField>
  );
}

// The single "Display" tab: display mode, exploded view, and section-plane clip.
export function DisplaySettingsSection({
  displaySettings,
  updateDisplaySettings,
  clipBounds = null,
  explodeMeshData = null
}) {
  const normalizedDisplaySettings = useMemo(
    () => normalizeDisplaySettings(displaySettings),
    [displaySettings]
  );
  const setDisplay = (patch) => {
    updateDisplaySettings?.((current) => ({
      ...normalizeDisplaySettings(current),
      ...patch
    }));
  };
  return (
    <div className="py-2" data-cad-display-settings-section="true">
      <ControlSubsection title="视图">
        <FileSheetSelectRow
          label="模式"
          value={normalizedDisplaySettings.mode}
          onValueChange={(nextValue) => setDisplay({ mode: nextValue })}
          ariaLabel="显示模式"
          options={DISPLAY_MODE_OPTIONS}
        />
        <ExplodedSliderRow
          displaySettings={normalizedDisplaySettings}
          updateDisplaySettings={updateDisplaySettings}
          explodeMeshData={explodeMeshData}
        />
      </ControlSubsection>

      <ClipSubsection
        displaySettings={normalizedDisplaySettings}
        updateDisplaySettings={updateDisplaySettings}
        clipBounds={clipBounds}
      />
    </div>
  );
}

export function buildDisplaySettingsTab(props) {
  return {
    id: FILE_SHEET_SECTION_IDS.THEME_DISPLAY,
    title: "显示",
    content: <DisplaySettingsSection {...props} />
  };
}
