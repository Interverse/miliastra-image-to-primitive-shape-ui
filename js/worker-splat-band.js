/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/ (also LICENSES/mw_splat-MPL-2.0.txt).
 * Based on mw_splat by Golden_Water, commit 0354838. */
/* Splat band helper: computes loss and gradients for a range of image rows.
 * Started by worker-splat.js; one per thread. */
"use strict";
// The job worker usually starts this from a blob with splat-core.js inlined.
if (typeof SplatCore === "undefined") importScripts("splat-core.js?v=8");

let band = null, cap = 0, shared = null;

self.onmessage = ({ data }) => {
  try {
    if (data.cmd === "init") {
      const target = new Float64Array(data.target);
      band = SplatCore.createBand(target, data.width, data.height, data.weights ? new Float64Array(data.weights) : null, data.background);
      cap = data.cap;
      shared = data.params ? { params: new Float64Array(data.params), grads: new Int32Array(data.grads), index: data.index } : null;
      self.postMessage({ ready: true });
      return;
    }
    if (data.cmd !== "pass") return;
    const p = shared ? shared.params : new Float64Array(data.params);
    const size = p.length * SplatCore.GRAD_COPIES;
    const copies = shared ? shared.grads.subarray(shared.index * size, (shared.index + 1) * size) : new Int32Array(size);
    const { loss } = band.passCopies(p, p.length / SplatCore.STRIDE, cap, data.y0, data.y1, copies);
    if (shared) self.postMessage({ id: data.id, loss });
    else self.postMessage({ id: data.id, loss, grad: copies.buffer }, [copies.buffer]);
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error && error.stack || error) });
  }
};
