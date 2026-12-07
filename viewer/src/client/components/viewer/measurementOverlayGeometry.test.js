import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMeasurementOverlay,
  measurementOverlayEqual
} from "./measurementOverlayGeometry.js";

class MockVector3 {
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  project() {
    // 简化正交投影：[-100, 100] 映射到 NDC [-1, 1]
    this.x /= 100;
    this.y /= 100;
    this.z /= 100;
    return this;
  }
}

const mockTHREE = { Vector3: MockVector3 };
const mockModelGroup = { localToWorld: (v) => v };

test("buildMeasurementOverlay 正确投影尺寸线、RGB 分量折线、交线、基准原点与捕捉图标", () => {
  const overlay = buildMeasurementOverlay({
    THREE: mockTHREE,
    camera: {},
    modelGroup: mockModelGroup,
    width: 200,
    height: 200,
    showOriginMarker: true,
    measurements: [
      {
        id: "m1",
        visible: true,
        kind: "distance",
        precision: "exact",
        primary: { key: "distance", label: "距离", value: 50, valueType: "length", precision: "exact" },
        geometry: {
          type: "distance",
          anchorA: [0, 0, 0],
          anchorB: [30, 40, 0],
          anchor: [15, 20, 0],
          componentSegments: [
            { axis: "x", label: "dx", from: [0, 0, 0], to: [30, 0, 0], value: 30 },
            { axis: "y", label: "dy", from: [30, 0, 0], to: [30, 40, 0], value: 40 }
          ]
        }
      }
    ],
    activeMeasurementId: "m1",
    hoverSnap: { snapKind: "center", point: [0, 0, 0] }
  });
  assert.ok(overlay);
  assert.equal(overlay.items.length, 1);
  assert.equal(overlay.items[0].line.ax, 100);
  assert.equal(overlay.items[0].line.ay, 100);
  assert.equal(overlay.items[0].line.bx, 130);
  assert.equal(overlay.items[0].componentLines.length, 2);
  assert.equal(overlay.items[0].componentLines[0].axis, "x");
  assert.equal(overlay.items[0].label.text, "50.00 mm");
  assert.deepEqual(overlay.originMarker, { x: 100, y: 100 });
  assert.equal(overlay.hoverMarker.snapKind, "center");
  assert.equal(overlay.hoverMarker.badgeText, "圆心");
});

test("measurementOverlayEqual 对 0.5px 内抖动判定相等，文本变化判定不等", () => {
  const base = buildMeasurementOverlay({
    THREE: mockTHREE,
    camera: {},
    modelGroup: mockModelGroup,
    width: 200,
    height: 200,
    hoverSnap: { snapKind: "endpoint", point: [10, 10, 0] }
  });
  const nudged = {
    ...base,
    hoverMarker: { ...base.hoverMarker, x: base.hoverMarker.x + 0.2 }
  };
  const moved = {
    ...base,
    hoverMarker: { ...base.hoverMarker, x: base.hoverMarker.x + 3 }
  };
  assert.equal(measurementOverlayEqual(base, nudged), true);
  assert.equal(measurementOverlayEqual(base, moved), false);
});
