/* History: finished results saved in this browser's IndexedDB.
 * "entries" holds the list rows (name, method, count, dates, thumbnail, size);
 * "jobs" holds what reopening needs: the source file, every setting (the job
 * config), the full result and editor state. Large pixel buffers in the result
 * are stored gzip-compressed, which is lossless. Nothing leaves the browser. */
(function (root) {
  "use strict";
  const DB = "mw-history", VERSION = 1, PACK_MIN = 65536;
  let dbPromise = null;

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") { reject(new Error("unavailable")); return; }
        const req = indexedDB.open(DB, VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("entries")) db.createObjectStore("entries", { keyPath: "id" });
          if (!db.objectStoreNames.contains("jobs")) db.createObjectStore("jobs", { keyPath: "id" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }
  const finished = (tx) => new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("aborted"));
  });
  const request = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  async function gzip(bytes) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
  }
  async function gunzip(blob) {
    return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }
  const bytesOf = (value) => value instanceof ArrayBuffer ? new Uint8Array(value)
    : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : null;

  // Source and preview pixels do not change when shapes are edited; reuse their compressed copy.
  const packCache = new WeakMap();
  /* Splits a result into cloneable fields and compressed pixel buffers.
   * Returns {result, packed, bytes}; bytes approximates the stored size. */
  async function pack(result) {
    const out = {}, packed = {};
    let bytes = 0;
    for (const [key, value] of Object.entries(result)) {
      const view = bytesOf(value);
      if (view && view.byteLength >= PACK_MIN && !key.endsWith("_png")) {
        let entry = packCache.get(value);
        if (!entry) {
          entry = { blob: await gzip(view), type: value instanceof ArrayBuffer ? "ArrayBuffer" : value.constructor.name };
          packCache.set(value, entry);
        }
        packed[key] = entry;
        bytes += entry.blob.size;
      } else {
        out[key] = value;
        if (view) bytes += view.byteLength;
      }
    }
    bytes += new Blob([JSON.stringify(out, (key, value) => bytesOf(value) ? undefined : value) || ""]).size;
    return { result: out, packed, bytes };
  }
  async function unpack(result, packed) {
    const out = { ...result };
    for (const [key, { blob, type }] of Object.entries(packed || {})) {
      const buffer = await gunzip(blob);
      out[key] = type === "ArrayBuffer" ? buffer : new root[type](buffer);
    }
    return out;
  }

  /* Saves (or replaces) one result. entry: list row; record: {file, config, result, ...}. */
  async function save(id, entry, record) {
    const { result, packed, bytes } = await pack(record.result);
    const extra = (record.file?.size || 0) + (record.poster?.size || 0) + (entry.thumb?.size || 0);
    const db = await open(), tx = db.transaction(["entries", "jobs"], "readwrite");
    tx.objectStore("entries").put({ ...entry, id, bytes: bytes + extra });
    tx.objectStore("jobs").put({ ...record, id, result, packed });
    await finished(tx);
    return bytes + extra;
  }
  async function list() {
    const db = await open();
    const rows = await request(db.transaction("entries").objectStore("entries").getAll());
    return rows.sort((a, b) => b.created - a.created);
  }
  async function load(id) {
    const db = await open();
    const row = await request(db.transaction("jobs").objectStore("jobs").get(id));
    if (!row) return null;
    const { packed, ...rest } = row;
    return { ...rest, result: await unpack(row.result, packed) };
  }
  async function remove(id) {
    const db = await open(), tx = db.transaction(["entries", "jobs"], "readwrite");
    tx.objectStore("entries").delete(id);
    tx.objectStore("jobs").delete(id);
    await finished(tx);
  }
  async function clear() {
    const db = await open(), tx = db.transaction(["entries", "jobs"], "readwrite");
    tx.objectStore("entries").clear();
    tx.objectStore("jobs").clear();
    await finished(tx);
  }
  // Asks the browser not to evict saved results under storage pressure.
  async function persist() {
    try { return Boolean(await navigator.storage?.persist?.()); } catch (e) { return false; }
  }

  root.JobHistory = { save, list, load, remove, clear, persist, pack, unpack };
})(typeof self !== "undefined" ? self : globalThis);
