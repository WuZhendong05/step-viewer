import { entryAssetUrl } from "cadjs/lib/entryAssets.js";
import { seedRenderJson } from "cadjs/lib/renderAssetClient.js";
import { resolvePackageAssetUrl } from "../components/workbench/hooks/packageAssetUrl.js";

const CAD_CATALOG_REFRESH_INTERVAL_MS = 2_000;
const CAD_CATALOG_FETCH_TIMEOUT_MS = 10_000;
const CAD_ASSET_ENSURE_TIMEOUT_MS = 180_000;
const CAD_ASSET_POLL_INTERVAL_MS = 800;
const CAD_DIR_QUERY_PARAM = "dir";
const CAD_FILE_QUERY_PARAM = "file";
const CAD_TASK_QUERY_PARAM = "task";
const CAD_ASSET_KEY_QUERY_PARAM = "key";
const CAD_FEATURE_SCOPE_QUERY_PARAM = "featureScope";
const CAD_FEATURES_URL_QUERY_PARAM = "featuresUrl";

// Task mode: an opaque ?task=<taskId> share URL. The resolved absolute directory
// lives ONLY here (in-memory) and is fed to /__cad/* as ?dir= — it is never written
// back to the address bar, history, or shared links.
let _taskDir = "";
let _taskResolvePromise = null;
let _bootstrapState = null;

function normalizeCadManifest(manifest) {
  if (!manifest || typeof manifest !== "object") {
    return {
      schemaVersion: 4,
      entries: [],
    };
  }

  return {
    schemaVersion: 4,
    entries: Array.isArray(manifest.entries) ? manifest.entries : [],
  };
}

const listeners = new Set();
let currentManifestSignature = "";
let currentSnapshot = {
  manifest: normalizeCadManifest(),
  revision: 0,
  catalogHydrated: false,
  catalogRefreshing: typeof window !== "undefined",
  catalogError: "",
  activeDir: "",
};
let refreshRequestId = 0;
let refreshInFlight = null;
let refreshLoopStarted = false;

currentManifestSignature = JSON.stringify(currentSnapshot.manifest);

function publishCadManifest(nextManifest, { hydrated = true, refreshing = false, error = "", activeDir = currentSnapshot.activeDir } = {}) {
  const manifest = normalizeCadManifest(nextManifest);
  const manifestSignature = JSON.stringify(manifest);
  const manifestChanged = manifestSignature !== currentManifestSignature;
  const nextSnapshot = {
    manifest: manifestChanged ? manifest : currentSnapshot.manifest,
    revision: currentSnapshot.revision + 1,
    catalogHydrated: hydrated,
    catalogRefreshing: refreshing,
    catalogError: error,
    activeDir,
  };
  if (
    !manifestChanged &&
    nextSnapshot.catalogHydrated === currentSnapshot.catalogHydrated &&
    nextSnapshot.catalogRefreshing === currentSnapshot.catalogRefreshing &&
    nextSnapshot.catalogError === currentSnapshot.catalogError &&
    nextSnapshot.activeDir === currentSnapshot.activeDir
  ) {
    return;
  }
  if (manifestChanged) {
    currentManifestSignature = manifestSignature;
  }
  currentSnapshot = {
    ...nextSnapshot,
  };
  for (const listener of listeners) {
    listener();
  }
}

function publishCadRefreshState({ refreshing = currentSnapshot.catalogRefreshing, error = currentSnapshot.catalogError, activeDir = currentSnapshot.activeDir } = {}) {
  if (
    refreshing === currentSnapshot.catalogRefreshing &&
    error === currentSnapshot.catalogError &&
    activeDir === currentSnapshot.activeDir
  ) {
    return;
  }
  currentSnapshot = {
    ...currentSnapshot,
    revision: currentSnapshot.revision + 1,
    catalogRefreshing: refreshing,
    catalogError: error,
    activeDir,
  };
  for (const listener of listeners) {
    listener();
  }
}

function readSearchParam(name) {
  if (typeof window === "undefined") {
    return "";
  }
  try {
    return String(new URL(window.location.href).searchParams.get(name) || "").trim();
  } catch {
    return "";
  }
}

/** The opaque taskId of the current page, or "" when not in task mode. */
export function readActiveTask() {
  return readSearchParam(CAD_TASK_QUERY_PARAM);
}

/** The content-addressed OSS asset key (?key=<sha256>), or "" when not in asset mode. */
export function readActiveAssetKey() {
  return readSearchParam(CAD_ASSET_KEY_QUERY_PARAM);
}

export function readActiveFeatureScope() {
  return readSearchParam(CAD_FEATURE_SCOPE_QUERY_PARAM);
}

export function readActiveFeaturesUrl() {
  return readSearchParam(CAD_FEATURES_URL_QUERY_PARAM);
}

export function resolveActiveAssetFeaturesUrl(serverInfo = _bootstrapState?.server || null) {
  const explicitUrl = readActiveFeaturesUrl();
  if (/^https?:\/\//i.test(explicitUrl)) {
    return explicitUrl;
  }
  const assetKey = readActiveAssetKey();
  const scope = readActiveFeatureScope();
  const ossBase = String(serverInfo?.ossPublicBaseUrl || "").trim().replace(/\/+$/, "");
  if (assetKey && scope && ossBase) {
    return `${ossBase}/assets/${encodeURIComponent(assetKey)}/features/${encodeURIComponent(scope)}.json`;
  }
  return "";
}

function normalizeStepDisplayName(rawName, assetKey) {
  const cleaned = String(rawName || "").trim().replace(/\\/g, "/").split("/").pop() || "";
  if (cleaned && /\.(step|stp)$/i.test(cleaned)) {
    return cleaned;
  }
  const stem = cleaned || `part_${String(assetKey || "model").slice(0, 12)}`;
  return `${stem}.step`;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function bootstrapAssetKeyStartup(options = {}) {
  const forceReload = Boolean(options?.forceReload);
  const assetKey = readActiveAssetKey();
  if (!assetKey || typeof window === "undefined") {
    return false;
  }
  publishCadRefreshState({ refreshing: true, error: "", activeDir: "" });
  try {
    let serverInfo = null;
    const preflight = !forceReload ? window.__cadServerInfoPromise : null;
    if (preflight) {
      delete window.__cadServerInfoPromise;
      try {
        serverInfo = await preflight;
      } catch {
        serverInfo = null;
      }
    }
    if (!serverInfo) {
      const serverResp = await fetchWithTimeout(
        "/__cad/server",
        { cache: "no-store" },
        CAD_CATALOG_FETCH_TIMEOUT_MS,
        "Timed out reading CAD Viewer server info"
      );
      if (!serverResp.ok) {
        throw new Error(`Failed to read CAD Viewer server info: ${serverResp.status}`);
      }
      serverInfo = await serverResp.json();
    }
    const ossBase = String(serverInfo?.ossPublicBaseUrl || "").trim().replace(/\/+$/, "");
    const schemaTag = String(serverInfo?.schemaTag || "").trim();
    if (!serverInfo?.ossAssetsEnabled || !ossBase || !schemaTag) {
      throw new Error("OSS asset preview is not configured on this viewer server.");
    }
    // Seed serverInfo immediately so CadWorkspace skips a duplicate /__cad/server fetch.
    _bootstrapState = { server: serverInfo, artifact: { ok: true, state: "ready" } };

    const packageBaseUrl = `${ossBase}/assets/${encodeURIComponent(assetKey)}/pkg/${encodeURIComponent(schemaTag)}`;
    const assemblyUrl = `${packageBaseUrl}/assembly.json`;

    // Hot path (99%): fetch assembly.json directly from OSS (zero backend model traffic).
    let assembly = null;
    const directResp = await fetchWithTimeout(
      assemblyUrl,
      forceReload
        ? { mode: "cors", cache: "no-store", referrerPolicy: "no-referrer" }
        : { mode: "cors", referrerPolicy: "no-referrer" },
      CAD_CATALOG_FETCH_TIMEOUT_MS,
      "Timed out loading 3D asset descriptor from OSS"
    );
    if (directResp.ok) {
      assembly = await directResp.json();
    } else if (directResp.status === 404) {
      // Cold path (1%): still building or schema upgrade -> ask backend to wait / lazy-rebuild.
      const ensureUrl = `/__cad/asset-ensure?key=${encodeURIComponent(assetKey)}`;
      const ensureResp = await fetchWithTimeout(
        ensureUrl,
        { method: "POST", cache: "no-store" },
        CAD_ASSET_ENSURE_TIMEOUT_MS,
        "Timed out preparing 3D model asset"
      );
      const ensureData = await ensureResp.json().catch(() => ({}));
      if (ensureResp.status === 404 || ensureData?.status === "not_found") {
        throw new Error("3D model asset not found.");
      }
      if (!ensureResp.ok && ensureResp.status !== 202) {
        throw new Error(String(ensureData?.error || `Failed to prepare 3D asset (${ensureResp.status})`));
      }
      if (ensureResp.status === 202 || ensureData?.status === "building") {
        const deadline = Date.now() + CAD_ASSET_ENSURE_TIMEOUT_MS;
        let ready = false;
        let staleRetried = false;
        while (Date.now() < deadline) {
          await sleepMs(CAD_ASSET_POLL_INTERVAL_MS);
          const statusResp = await fetchWithTimeout(
            `/__cad/asset-status?key=${encodeURIComponent(assetKey)}`,
            { cache: "no-store" },
            CAD_CATALOG_FETCH_TIMEOUT_MS,
            "Timed out polling 3D asset status"
          );
          const statusData = await statusResp.json().catch(() => ({}));
          if (statusResp.status === 404 || statusData?.status === "not_found") {
            throw new Error("3D model asset not found.");
          }
          if (statusData?.status === "ready") {
            ready = true;
            break;
          }
          if (statusData?.status === "failed") {
            throw new Error(String(statusData?.error || "3D asset build failed."));
          }
          if (statusData?.status === "stale" && !staleRetried) {
            staleRetried = true;
            const retryResp = await fetchWithTimeout(
              ensureUrl,
              { method: "POST", cache: "no-store" },
              CAD_ASSET_ENSURE_TIMEOUT_MS,
              "Timed out rebuilding 3D model asset"
            );
            const retryData = await retryResp.json().catch(() => ({}));
            if (retryResp.ok && retryData?.status === "ready") {
              ready = true;
              break;
            }
          }
        }
        if (!ready) {
          throw new Error("Timed out waiting for 3D model asset build.");
        }
      }
      const reloadResp = await fetchWithTimeout(
        assemblyUrl,
        { mode: "cors", cache: "no-store", referrerPolicy: "no-referrer" },
        CAD_CATALOG_FETCH_TIMEOUT_MS,
        "Timed out loading rebuilt 3D asset descriptor from OSS"
      );
      if (!reloadResp.ok) {
        throw new Error(`Failed to load 3D asset from OSS (${reloadResp.status})`);
      }
      assembly = await reloadResp.json();
    } else {
      throw new Error(`Failed to load 3D asset from OSS (${directResp.status})`);
    }

    if (!assembly || typeof assembly !== "object" || assembly.kind !== "assembly-package") {
      throw new Error("Invalid 3D asset package descriptor.");
    }

    // Pre-seed assembly.json so useCadAssets does not fetch it twice.
    seedRenderJson(assemblyUrl, assembly);

    const fileName = normalizeStepDisplayName(assembly.stepPath, assetKey);
    const occurrences = Array.isArray(assembly.occurrences) ? assembly.occurrences : [];
    const kind = occurrences.length > 1 ? "assembly" : "part";
    const entry = {
      file: fileName,
      rootRelativeFile: fileName,
      kind,
      url: packageBaseUrl,
      hash: `${assetKey.slice(0, 16)}:${schemaTag}`,
      bytes: 0,
      sourceKind: "step",
      assetKey,
    };

    _bootstrapState = {
      file: fileName,
      server: serverInfo,
      artifact: { ok: true, state: "ready" },
    };

    publishCadManifest(
      { schemaVersion: 4, entries: [entry] },
      { hydrated: true, refreshing: false, error: "", activeDir: "" }
    );
    return true;
  } catch (error) {
    publishCadManifest(
      { schemaVersion: 4, entries: [] },
      {
        hydrated: true,
        refreshing: false,
        error: error instanceof Error ? error.message : String(error),
        activeDir: "",
      }
    );
    return false;
  }
}

export function peekBootstrapServerInfo() {
  return _bootstrapState?.server || null;
}

export function consumeBootstrapArtifactStatus(fileRef) {
  if (!_bootstrapState?.artifact) {
    return null;
  }
  const target = String(fileRef || "").trim();
  const bootFile = String(_bootstrapState.file || "").trim();
  if (bootFile && target && bootFile !== target && !target.endsWith(`/${bootFile}`)) {
    return null;
  }
  const status = _bootstrapState.artifact;
  _bootstrapState.artifact = null;
  return status;
}

export function consumeBootstrapFeaturesPayload(featuresParam) {
  if (!_bootstrapState?.features) {
    return null;
  }
  const requested = String(featuresParam || "").trim();
  const bootFeatures = String(_bootstrapState.featuresParam || "").trim();
  if (bootFeatures && requested && bootFeatures !== requested) {
    return null;
  }
  const payload = _bootstrapState.features;
  _bootstrapState.features = null;
  return payload;
}

export async function bootstrapTaskStartup() {
  const task = readActiveTask();
  if (!task || typeof window === "undefined") {
    return false;
  }
  let payload = null;
  try {
    const preflight = window.__cadBootstrapPromise;
    if (preflight) {
      delete window.__cadBootstrapPromise;
      payload = await preflight;
    }
    if (!payload) {
      const url = `/__cad/bootstrap${window.location.search || `?task=${encodeURIComponent(task)}`}`;
      const response = await fetchWithTimeout(
        url,
        { cache: "no-store" },
        CAD_CATALOG_FETCH_TIMEOUT_MS,
        "Timed out bootstrapping CAD task"
      );
      if (response.ok) {
        payload = await response.json();
      }
    }
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== "object" || !payload.dir || !payload.catalog) {
    return false;
  }
  _taskDir = String(payload.dir || "").trim();
  const fileParam = readSearchParam(CAD_FILE_QUERY_PARAM);
  const featuresParam = readSearchParam("features");
  _bootstrapState = {
    task,
    file: fileParam,
    featuresParam,
    server: payload.server || null,
    artifact: payload.artifact || null,
    features: payload.features || null,
  };
  if (payload.assembly && payload.artifact?.state === "ready" && Array.isArray(payload.catalog?.entries)) {
    const matchedEntry = payload.catalog.entries.find(
      (entry) => !fileParam || entry?.rootRelativeFile === fileParam || entry?.file === fileParam
    ) || payload.catalog.entries[0];
    const glbUrl = matchedEntry ? entryAssetUrl(matchedEntry, "glb") : "";
    const assemblyUrl = glbUrl ? resolvePackageAssetUrl(glbUrl, "assembly.json") : "";
    if (assemblyUrl) {
      seedRenderJson(assemblyUrl, payload.assembly);
    }
  }
  publishCadManifest(payload.catalog, {
    hydrated: true,
    refreshing: false,
    error: "",
    activeDir: _taskDir,
  });
  return true;
}

/**
 * Resolve ?task=<taskId> to its absolute uploads directory via the constrained
 * server resolver (/__cad/resolve). The result is cached in memory ONLY — never
 * in the URL. Resolves to "" when there is no task.
 */
export async function ensureTaskResolved() {
  const task = readActiveTask();
  if (!task) {
    return "";
  }
  if (_taskDir) {
    return _taskDir;
  }
  if (_taskResolvePromise) {
    return _taskResolvePromise;
  }
  _taskResolvePromise = (async () => {
    const url = `/__cad/resolve?${new URLSearchParams({ task }).toString()}`;
    const response = await fetchWithTimeout(
      url,
      { cache: "no-store" },
      CAD_CATALOG_FETCH_TIMEOUT_MS,
      "Timed out resolving task"
    );
    if (!response.ok) {
      throw new Error(await readJsonError(response, `Failed to resolve task ${response.status}`));
    }
    const payload = await response.json();
    _taskDir = String(payload?.dir || "").trim();
    return _taskDir;
  })().finally(() => {
    _taskResolvePromise = null;
  });
  return _taskResolvePromise;
}

/**
 * The directory the page is showing: the URL's PATH, exactly as in a file:// URL.
 *
 * `http://127.0.0.1:3245/Users/me/models` opens `/Users/me/models`. The bare origin
 * names no directory and returns "", which the backend reads as its cwd.
 *
 * The URL is the only source of truth — there is deliberately no stored fallback.
 * A dir that persisted in sessionStorage used to make the same URL render different
 * models depending on what you had opened before.
 */
export function readActiveCadDir() {
  if (typeof window === "undefined") {
    return "";
  }
  // OSS asset mode: never treat the URL pathname (e.g. "/embed") as a local dir.
  if (readActiveAssetKey()) {
    return "";
  }
  // Task mode: the directory comes from the in-memory resolver cache, never from
  // the URL (the URL only carries the opaque taskId). Empty until resolved.
  if (readActiveTask()) {
    return _taskDir;
  }
  let pathname = "";
  try {
    pathname = new URL(window.location.href).pathname;
  } catch {
    return "";
  }
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // A malformed escape leaves the raw path; the backend rejects it with a clear error.
  }
  const trimmed = String(decoded || "").replace(/\/+$/, "");
  return trimmed === "" || trimmed === "/" ? "" : trimmed;
}

function cadApiUrl(path, {
  activeDir = readActiveCadDir(),
  includeFile = false,
  params = {},
} = {}) {
  const url = new URL(path, "http://cad.local");
  const task = readActiveTask();
  if (task) {
    // Task mode: drive reads by the opaque taskId (server resolves the dir);
    // the absolute dir is never placed on the wire either.
    url.searchParams.set(CAD_TASK_QUERY_PARAM, task);
  } else if (activeDir) {
    url.searchParams.set(CAD_DIR_QUERY_PARAM, activeDir);
  }
  if (includeFile) {
    const file = readSearchParam(CAD_FILE_QUERY_PARAM);
    if (file) {
      url.searchParams.set(CAD_FILE_QUERY_PARAM, file);
    }
  }
  for (const [key, value] of Object.entries(params)) {
    const text = String(value ?? "").trim();
    if (text) {
      url.searchParams.set(key, text);
    }
  }
  return `${url.pathname}${url.search}`;
}

async function readJsonError(response, fallback) {
  try {
    const payload = await response.json();
    const error = String(
      payload?.error ||
      payload?.result?.error ||
      payload?.result?.validation?.error?.message ||
      fallback
    ).trim();
    return error || fallback;
  } catch {
    return fallback;
  }
}

async function fetchWithTimeout(url, options, timeoutMs, timeoutMessage) {
  if (typeof AbortController !== "function") {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(timeoutMessage);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function refreshCadCatalog({ markRefreshing = !currentSnapshot.catalogHydrated } = {}) {
  if (typeof window === "undefined") {
    return;
  }
  if (refreshInFlight) {
    return refreshInFlight;
  }
  const requestId = ++refreshRequestId;
  const activeDir = readActiveCadDir();
  if (markRefreshing) {
    publishCadRefreshState({ refreshing: true, error: "", activeDir });
  }
  refreshInFlight = (async () => {
    try {
      const response = await fetchWithTimeout(
        cadApiUrl("/__cad/catalog", { activeDir, includeFile: true }),
        { cache: "no-store" },
        CAD_CATALOG_FETCH_TIMEOUT_MS,
        `Timed out loading CAD catalog after ${CAD_CATALOG_FETCH_TIMEOUT_MS / 1000}s`
      );
      if (!response.ok) {
        throw new Error(await readJsonError(
          response,
          `Failed to read CAD catalog: ${response.status} ${response.statusText}`
        ));
      }
      const catalog = await response.json();
      if (requestId === refreshRequestId) {
        publishCadManifest(catalog, { hydrated: true, refreshing: false, error: "", activeDir });
      }
    } catch (error) {
      if (requestId === refreshRequestId) {
        publishCadManifest(currentSnapshot.manifest, {
          hydrated: true,
          refreshing: false,
          error: error instanceof Error ? error.message : String(error),
          activeDir,
        });
      }
      throw error;
    } finally {
      if (requestId === refreshRequestId) {
        refreshInFlight = null;
      }
    }
  })();
  return refreshInFlight;
}

// Unified render-artifact client API. GET reports freshness ({ state: "ready" | "needs-build" |
// "error", ... }); a direct-render entry is always "ready". (Replaced the STEP-specific
// requestStepSourceStatus + requestStepArtifactGeneration.)
export async function requestArtifactStatus(fileRef, { signal } = {}) {
  if (typeof window === "undefined") {
    return null;
  }
  if (readActiveAssetKey()) {
    return { ok: true, state: "ready" };
  }
  const normalizedFileRef = String(fileRef || "").trim();
  if (!normalizedFileRef) {
    throw new Error("Missing file");
  }
  const response = await fetch(cadApiUrl("/__cad/artifact", {
    params: { file: normalizedFileRef },
  }), {
    method: "GET",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(await readJsonError(
      response,
      `Failed to check render artifact: ${response.status} ${response.statusText}`
    ));
  }
  return response.json();
}

// POST (re)builds the artifact and publishes the refreshed catalog; resolves to
// { ok, state: "ready" | "error", ... }.
export async function requestArtifact(fileRef, { force = false, signal } = {}) {
  if (typeof window === "undefined") {
    return null;
  }
  if (readActiveAssetKey()) {
    return { ok: true, state: "ready" };
  }
  const normalizedFileRef = String(fileRef || "").trim();
  if (!normalizedFileRef) {
    throw new Error("Missing file");
  }
  const response = await fetch(cadApiUrl("/__cad/artifact", {
    params: { file: normalizedFileRef, ...(force ? { force: "1" } : {}) },
  }), {
    method: "POST",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(await readJsonError(
      response,
      `Failed to generate render artifact: ${response.status} ${response.statusText}`
    ));
  }
  const payload = await response.json();
  if (payload?.catalog) {
    publishCadManifest(payload.catalog);
  }
  return payload;
}

export function getCadManifestSnapshot() {
  return currentSnapshot;
}

export function subscribeCadManifest(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (import.meta.hot) {
  import.meta.hot.on("cad-catalog:changed", (data = {}) => {
    const changedDir = String(data?.dir || "").trim();
    const activeDir = readActiveCadDir();
    if (changedDir && activeDir && changedDir !== activeDir) {
      return;
    }
    refreshCadCatalog().catch((error) => {
      console.warn("Failed to refresh CAD catalog", error);
    });
  });
}

if (typeof window !== "undefined") {
  const refreshSilently = () => {
    refreshCadCatalog({ markRefreshing: false }).catch((error) => {
      if (import.meta.env.DEV) {
        console.warn("Failed to refresh CAD catalog", error);
      }
    });
  };

  const activeAssetKey = readActiveAssetKey();
  const activeTask = readActiveTask();
  if (activeAssetKey) {
    bootstrapAssetKeyStartup().catch((error) => {
      if (import.meta.env.DEV) {
        console.warn("Failed to bootstrap OSS CAD asset", error);
      }
    });
  } else if (activeTask) {
    bootstrapTaskStartup()
      .then((ok) => {
        if (ok) {
          return;
        }
        return ensureTaskResolved().finally(() => refreshCadCatalog());
      })
      .catch((error) => {
        if (import.meta.env.DEV) {
          console.warn("Failed to bootstrap CAD task", error);
        }
      });
  } else {
    refreshCadCatalog().catch((error) => {
      if (import.meta.env.DEV) {
        console.warn("Failed to refresh CAD catalog", error);
      }
    });
  }

  // Task / OSS asset mode displays a single model; avoid pointless 2s catalog polling.
  if (!refreshLoopStarted && !activeTask && !activeAssetKey) {
    refreshLoopStarted = true;
    window.setInterval(() => {
      if (document.visibilityState !== "hidden") {
        refreshSilently();
      }
    }, CAD_CATALOG_REFRESH_INTERVAL_MS);
    window.addEventListener("focus", refreshSilently);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") {
        refreshSilently();
      }
    });
  }
}
