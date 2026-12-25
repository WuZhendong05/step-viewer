import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMeasurementOverlay,
  computeElbowLeaderPath,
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

test("双选连线与单选孔径统一生成折线引出并自动避让零件投影边界", () => {
  // 视口 800x600，零件投影在中心 [-50..50, -40..40] -> 屏幕 x:[200..600], y:[180..420]
  const overlay = buildMeasurementOverlay({
    THREE: mockTHREE,
    camera: {},
    modelGroup: mockModelGroup,
    modelBounds: { min: [-50, -40, 0], max: [50, 40, 20] },
    width: 800,
    height: 600,
    showOriginMarker: true,
    measurements: [
      {
        id: "m-pair",
        mode: "pair",
        visible: true,
        kind: "distance",
        precision: "exact",
        primary: { key: "centerDistance", label: "中心距", value: 30.5, valueType: "length", precision: "exact" },
        geometry: {
          type: "distance",
          anchorA: [-10, 0, 0],
          anchorB: [10, 0, 0],
          anchor: [0, 0, 0]
        }
      }
    ],
    activeMeasurementId: "m-pair"
  });

  const item = overlay.items[0];
  assert.ok(item.leaderAnchor);
  assert.ok(item.leader);
  // 中点落在屏幕中心 (400, 300)
  assert.equal(item.leaderAnchor.x, 400);
  assert.equal(item.leaderAnchor.y, 300);
  // 自动避让后数值牌应被拉出零件投影上下边界之外（y < 180 或 y > 420）
  assert.ok(item.label.y < 180 || item.label.y > 420, `expected label outside part box, got y=${item.label.y}`);
  // 折线起点连着中点，终点连着数值牌
  assert.equal(item.leader.ax, 400);
  assert.equal(item.leader.ay, 300);
  assert.equal(item.leader.bx, item.label.x);
  assert.equal(item.leader.by, item.label.y);
  assert.equal(item.leader.ky, item.label.y);

  // 单选孔径（pendingMeasurement）无预览时自动投影到 3D 视口且带折线引出
  const singleOverlay = buildMeasurementOverlay({
    THREE: mockTHREE,
    camera: {},
    modelGroup: mockModelGroup,
    modelBounds: { min: [-50, -40, 0], max: [50, 40, 20] },
    width: 800,
    height: 600,
    pendingTarget: { referenceId: "face:12", point: [0, 0, 0] },
    pendingMeasurement: {
      mode: "single",
      kind: "diameter",
      precision: "exact",
      primary: { key: "diameter", label: "直径", prefix: "Ø", value: 12, valueType: "length", precision: "exact" },
      geometry: {
        type: "diameter",
        anchorA: [-6, 0, 0],
        anchorB: [6, 0, 0],
        anchor: [0, 0, 0]
      }
    }
  });
  assert.equal(singleOverlay.items.length, 1);
  assert.ok(singleOverlay.items[0].leaderAnchor);
  assert.ok(singleOverlay.items[0].leader);
  assert.equal(singleOverlay.items[0].label.text, "Ø12.00 mm");

  // 拖动数值牌跨过中点左右两侧时，折线水平托肩自动翻转方向
  const rightElbow = computeElbowLeaderPath({ x: 300, y: 200 }, { x: 420, y: 120 });
  const leftElbow = computeElbowLeaderPath({ x: 300, y: 200 }, { x: 180, y: 120 });
  assert.ok(rightElbow.kx > 300 && rightElbow.kx < 420);
  assert.ok(leftElbow.kx < 300 && leftElbow.kx > 180);
});

test("悬停捕捉徽章按面/边子类型输出细分文案与 subType，变化时触发 overlay 更新", () => {
  const mk = (hoverSnap) => buildMeasurementOverlay({
    THREE: mockTHREE,
    camera: {},
    modelGroup: mockModelGroup,
    width: 400,
    height: 300,
    hoverSnap: { point: [0, 0, 0], ...hoverSnap }
  });

  const plane = mk({ snapKind: "face", surfaceType: "plane" });
  const cyl = mk({ snapKind: "face", surfaceType: "cylinder" });
  const lineEdge = mk({ snapKind: "edge", curveType: "line" });
  const circleEdge = mk({ snapKind: "edge", curveType: "circle" });
  const endpoint = mk({ snapKind: "endpoint" });

  assert.equal(plane.hoverMarker.badgeText, "平面");
  assert.equal(plane.hoverMarker.subType, "plane");
  assert.equal(cyl.hoverMarker.badgeText, "圆柱面");
  assert.equal(cyl.hoverMarker.subType, "cylinder");
  assert.equal(lineEdge.hoverMarker.badgeText, "直线边");
  assert.equal(lineEdge.hoverMarker.subType, "line");
  assert.equal(circleEdge.hoverMarker.badgeText, "圆边");
  assert.equal(circleEdge.hoverMarker.subType, "circle");
  assert.equal(endpoint.hoverMarker.badgeText, "端点");
  assert.equal(endpoint.hoverMarker.subType, "endpoint");

  // 同位置从平面移到圆柱面时，overlay 判定为变化以刷新色条微牌
  assert.equal(measurementOverlayEqual(plane, cyl), false);
});
