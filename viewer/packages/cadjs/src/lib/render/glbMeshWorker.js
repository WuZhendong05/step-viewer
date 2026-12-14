import { selectorBundleFromGlbBuffer } from "../../common/stepGlbContainer.mjs";
import { buildMeshDataFromGlbBuffer } from "./glbMeshData.js";
import { meshDataTransferList } from "./meshTransfer.js";

const activeControllers = new Map();

function fetchError(url, response) {
  return new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
}

async function loadArrayBuffer(url, signal) {
  const options = /^https?:\/\//i.test(String(url || ""))
    ? { signal, mode: "cors", referrerPolicy: "no-referrer" }
    : { signal };
  const response = await fetch(url, options);
  if (!response.ok) {
    throw fetchError(url, response);
  }
  return response.arrayBuffer();
}

function selectorBundleTransferList(bundle) {
  const buffers = bundle?.buffers;
  if (!buffers || typeof buffers !== "object") {
    return [];
  }
  const seen = new Set();
  const list = [];
  for (const view of Object.values(buffers)) {
    const buf = view?.buffer;
    if (buf instanceof ArrayBuffer && !seen.has(buf)) {
      seen.add(buf);
      list.push(buf);
    }
  }
  return list;
}

self.addEventListener("message", async (event) => {
  const message = event.data || {};
  const id = message.id;
  if (!id) {
    return;
  }

  if (message.type === "cancel") {
    activeControllers.get(id)?.abort();
    activeControllers.delete(id);
    return;
  }

  if (message.type !== "loadGlb") {
    return;
  }

  const controller = new AbortController();
  activeControllers.set(id, controller);
  try {
    const buffer = await loadArrayBuffer(message.url, controller.signal);
    const meshData = await buildMeshDataFromGlbBuffer(buffer);
    let selectorBundle = null;
    if (message.includeSelectorBundle) {
      try {
        selectorBundle = selectorBundleFromGlbBuffer(buffer, { copyBuffers: true });
      } catch {
        selectorBundle = null;
      }
    }
    if (controller.signal.aborted) {
      return;
    }
    const transfers = [
      ...meshDataTransferList(meshData),
      ...selectorBundleTransferList(selectorBundle),
    ];
    self.postMessage(
      { id, ok: true, meshData, selectorBundle },
      transfers
    );
  } catch (error) {
    if (!controller.signal.aborted) {
      self.postMessage({
        id,
        ok: false,
        error: {
          name: error?.name || "Error",
          message: error instanceof Error ? error.message : String(error)
        }
      });
    }
  } finally {
    activeControllers.delete(id);
  }
});
