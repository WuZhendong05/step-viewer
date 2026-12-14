import assert from "node:assert/strict";
import test from "node:test";

import {
  bootstrapAssetKeyStartup,
  getCadManifestSnapshot,
  readActiveAssetKey,
  readActiveCadDir,
  readActiveTask,
  ensureTaskResolved,
  resolveActiveAssetFeaturesUrl,
} from "./cadManifestStore.js";

function withWindow(url, callback) {
  const previousWindow = globalThis.window;
  globalThis.window = { location: { href: url } };
  try {
    return callback({
      setHref(nextUrl) {
        globalThis.window.location.href = nextUrl;
      },
    });
  } finally {
    if (previousWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
  }
}

test("readActiveCadDir returns the URL path as the directory", () => {
  withWindow("http://viewer.test/tmp/models", () => {
    assert.equal(readActiveCadDir(), "/tmp/models");
  });
});

test("readActiveCadDir ignores the file query param", () => {
  withWindow("http://viewer.test/tmp/models?file=robots/next.step", () => {
    assert.equal(readActiveCadDir(), "/tmp/models");
  });
});

test("readActiveCadDir decodes percent-escaped path segments", () => {
  withWindow("http://viewer.test/tmp/my%20models", () => {
    assert.equal(readActiveCadDir(), "/tmp/my models");
  });
});

test("readActiveCadDir keeps a path containing dots intact", () => {
  // A dotted directory must not be mistaken for a file extension.
  withWindow("http://viewer.test/Users/me/v0.4/models", () => {
    assert.equal(readActiveCadDir(), "/Users/me/v0.4/models");
  });
});

test("readActiveCadDir strips a trailing slash", () => {
  withWindow("http://viewer.test/tmp/models/", () => {
    assert.equal(readActiveCadDir(), "/tmp/models");
  });
});

test("readActiveCadDir treats the bare origin as no directory", () => {
  // "" makes the backend fall back to its cwd.
  withWindow("http://viewer.test/", () => {
    assert.equal(readActiveCadDir(), "");
  });
});

test("readActiveCadDir has no stored fallback — the URL is the only source", () => {
  withWindow("http://viewer.test/tmp/models", ({ setHref }) => {
    assert.equal(readActiveCadDir(), "/tmp/models");

    // Navigating to the bare origin must NOT resurrect the previous directory.
    setHref("http://viewer.test/?file=robot.step");
    assert.equal(readActiveCadDir(), "");
  });
});

test("readActiveCadDir follows the path when it changes", () => {
  withWindow("http://viewer.test/tmp/models", ({ setHref }) => {
    assert.equal(readActiveCadDir(), "/tmp/models");

    setHref("http://viewer.test/tmp/other");
    assert.equal(readActiveCadDir(), "/tmp/other");
  });
});

// --- task mode: opaque ?task= share URLs, dir only in memory ---

test("readActiveTask returns the opaque taskId", () => {
  withWindow("http://viewer.test/?task=20260821_115310_bd87a6&file=part.step", () => {
    assert.equal(readActiveTask(), "20260821_115310_bd87a6");
  });
});

test("readActiveTask is empty outside task mode", () => {
  withWindow("http://viewer.test/tmp/models?file=a.step", () => {
    assert.equal(readActiveTask(), "");
  });
});

test("task mode: readActiveCadDir is empty before resolve and never reads the URL path", () => {
  // The URL only carries the taskId; before the resolver returns, there is no dir.
  withWindow("http://viewer.test/?task=20260821_115310_bd87a6", () => {
    assert.equal(readActiveCadDir(), "");
  });
});

test("ensureTaskResolved caches the dir in memory via /__cad/resolve", async () => {
  const calls = [];
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  globalThis.window = { location: { href: "http://viewer.test/?task=20260821_115310_bd87a6" } };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ dir: "D:/uploads/20260821_115310_bd87a6" }) };
  };
  try {
    assert.equal(await ensureTaskResolved(), "D:/uploads/20260821_115310_bd87a6");
    assert.equal(readActiveCadDir(), "D:/uploads/20260821_115310_bd87a6");
    assert.equal(calls.length, 1, "resolver should be called once");
    assert.ok(calls[0].includes("/__cad/resolve"), calls[0]);
    assert.ok(calls[0].includes("task=20260821_115310_bd87a6"), calls[0]);
  } finally {
    globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  }
});

// --- OSS asset mode: /embed?key=<sha256> ---

test("asset mode: readActiveAssetKey reads ?key= and readActiveCadDir ignores /embed path", () => {
  withWindow("http://viewer.test/embed?key=0123456789abcdef&featureScope=dfm_v1", () => {
    assert.equal(readActiveAssetKey(), "0123456789abcdef");
    assert.equal(readActiveCadDir(), "");
    assert.equal(
      resolveActiveAssetFeaturesUrl({ ossPublicBaseUrl: "https://bkt.oss-cn-shenzhen.aliyuncs.com/cad-viewer-dev" }),
      "https://bkt.oss-cn-shenzhen.aliyuncs.com/cad-viewer-dev/assets/0123456789abcdef/features/dfm_v1.json"
    );
  });
});

test("bootstrapAssetKeyStartup loads directly from OSS on hot path and falls back on 404", async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const assetKey = "a".repeat(64);
  const ossBase = "https://bkt.oss-cn-shenzhen.aliyuncs.com/cad-viewer-dev";
  const assemblyUrl = `${ossBase}/assets/${assetKey}/pkg/v4_t1_e1/assembly.json`;
  const sampleAssembly = {
    kind: "assembly-package",
    packageSchemaVersion: 4,
    stepPath: "bracket.step",
    components: { c1: { glb: "components/1111.glb" } },
    occurrences: [{ id: "o1", component: "c1" }],
  };

  let assemblyHits = 0;
  let ensureHits = 0;
  globalThis.window = { location: { href: `http://viewer.test/embed?key=${assetKey}` } };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u === "/__cad/server") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ossAssetsEnabled: true,
          ossPublicBaseUrl: ossBase,
          schemaTag: "v4_t1_e1",
        }),
      };
    }
    if (u === assemblyUrl) {
      assemblyHits += 1;
      if (assemblyHits === 1) {
        // Simulate cold path 404 on first fetch
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => sampleAssembly };
    }
    if (u === `/__cad/asset-ensure?key=${assetKey}` && opts.method === "POST") {
      ensureHits += 1;
      return { ok: true, status: 200, json: async () => ({ ok: true, status: "ready" }) };
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };
  try {
    const ok = await bootstrapAssetKeyStartup();
    assert.equal(ok, true);
    assert.equal(ensureHits, 1);
    assert.equal(assemblyHits, 2);
    const snap = getCadManifestSnapshot();
    assert.equal(snap.catalogHydrated, true);
    assert.equal(snap.catalogError, "");
    assert.equal(snap.manifest.entries.length, 1);
    assert.equal(snap.manifest.entries[0].file, "bracket.step");
    assert.equal(snap.manifest.entries[0].url, `${ossBase}/assets/${assetKey}/pkg/v4_t1_e1`);
  } finally {
    globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  }
});
