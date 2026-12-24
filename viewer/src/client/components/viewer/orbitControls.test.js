import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

import {
  applyOrthographicZoomLimits,
  ORTHO_MAX_ZOOM,
  ORTHO_MIN_ZOOM,
  orbitControlsDeltaSeconds,
  PREVIEW_AUTO_ROTATE_SPEED,
  PREVIEW_ORBIT_SECONDS_PER_TURN,
  updateOrbitControls
} from "./orbitControls.js";

test("preview auto-rotate speed uses the configured full-turn duration", () => {
  assert.equal(PREVIEW_ORBIT_SECONDS_PER_TURN, 60);
  assert.equal(PREVIEW_AUTO_ROTATE_SPEED, 1);
});

test("orbitControlsDeltaSeconds converts animation timestamps from ms to seconds", () => {
  assert.equal(orbitControlsDeltaSeconds(1016, 1000), 0.016);
});

test("orbitControlsDeltaSeconds preserves slow render frames", () => {
  assert.equal(orbitControlsDeltaSeconds(1400, 1000), 0.4);
});

test("orbitControlsDeltaSeconds clamps stale frame gaps", () => {
  assert.equal(orbitControlsDeltaSeconds(3000, 1000), 1);
});

test("updateOrbitControls passes seconds while auto-rotate is active", () => {
  const updateArgs = [];
  const controls = {
    autoRotate: true,
    update(...args) {
      updateArgs.push(args);
      return true;
    }
  };
  const state = { orbitControlsLastTimestamp: 1000 };

  assert.equal(updateOrbitControls(controls, 1016, state), true);
  assert.deepEqual(updateArgs, [[0.016]]);
  assert.equal(state.orbitControlsLastTimestamp, 1016);
});

test("updateOrbitControls resets timing when auto-rotate is inactive", () => {
  const updateArgs = [];
  const controls = {
    autoRotate: false,
    update(...args) {
      updateArgs.push(args);
      return false;
    }
  };
  const state = { orbitControlsLastTimestamp: 1016 };

  assert.equal(updateOrbitControls(controls, 1032, state), false);
  assert.deepEqual(updateArgs, [[]]);
  assert.equal(state.orbitControlsLastTimestamp, 0);
});

test("applyOrthographicZoomLimits enforces finite positive zoom bounds", () => {
  const controls = { minZoom: 0, maxZoom: Number.POSITIVE_INFINITY };
  assert.equal(applyOrthographicZoomLimits(controls), true);
  assert.equal(controls.minZoom, ORTHO_MIN_ZOOM);
  assert.equal(controls.maxZoom, ORTHO_MAX_ZOOM);
  assert.ok(Number.isFinite(controls.minZoom) && controls.minZoom > 0);
  assert.ok(Number.isFinite(controls.maxZoom) && controls.maxZoom > controls.minZoom);
  assert.equal(applyOrthographicZoomLimits(null), false);
});

test("OrbitControls orthographic wheel zoom stays finite when devicePixelRatio < 1", () => {
  const listeners = new Map();
  const rootListeners = new Map();
  const rootNode = {
    addEventListener(type, fn) {
      rootListeners.set(type, fn);
    },
    removeEventListener(type) {
      rootListeners.delete(type);
    }
  };
  const domElement = {
    style: {},
    clientWidth: 800,
    clientHeight: 600,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 600 };
    },
    getRootNode() {
      return rootNode;
    }
  };

  const previousWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 0.8 };
  const camera = new THREE.OrthographicCamera(-160, 160, 120, -120, 0.1, 50000);
  camera.up.set(0, 0, 1);
  camera.position.set(180, -180, 120);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();

  const controls = new OrbitControls(camera, domElement);
  controls.zoomToCursor = true;
  controls.zoomSpeed = 2.5;
  applyOrthographicZoomLimits(controls);

  try {
    const onWheel = listeners.get("wheel");
    assert.equal(typeof onWheel, "function");

    for (const deltaY of [-120, 120, -100000, 100000]) {
      onWheel({
        deltaY,
        clientX: 460,
        clientY: 280,
        preventDefault() {}
      });
      assert.ok(
        Number.isFinite(camera.zoom) &&
        camera.zoom >= ORTHO_MIN_ZOOM &&
        camera.zoom <= ORTHO_MAX_ZOOM,
        `expected finite bounded zoom for deltaY=${deltaY}, got ${camera.zoom}`
      );
      for (const value of [
        ...camera.position.toArray(),
        ...controls.target.toArray(),
        ...camera.quaternion.toArray(),
        ...camera.projectionMatrix.elements
      ]) {
        assert.ok(Number.isFinite(value), `expected finite camera state for deltaY=${deltaY}`);
      }
    }
  } finally {
    controls.dispose();
    if (previousWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
  }
});
