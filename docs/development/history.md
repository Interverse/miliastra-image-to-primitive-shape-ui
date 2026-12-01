# History (saved results)

The **History** card in the upload page's right sidebar lists finished results
saved in this browser. Nothing is uploaded.

## What is saved

`saveHistory` in `js/app.js` runs when a job finishes (`done`) or is paused
and saved (`paused`). Each entry stores:

- the source file (image, GIF or video) as uploaded;
- the job config, which holds every selected setting (method, count, speed,
  Detail, shapes, scale, opacity, PNG mode, focus areas, ...);
- the full result object from the worker (shapes, engine drawing, previews,
  animation frames);
- editor state: edited shapes, the original Primitives shapes (to tell whether
  the result was edited), origin, export file name and the GIF/video poster.

Imported JSON/CSS/SVG results are not saved; the user already has that file.
Undo history and zoom are not saved.

Edits to a shown result mark it dirty (`markHistoryDirty`, from
`scheduleFittedThumb`, origin and export-name inputs). It is saved again one
second after the last change, when another result is shown, when leaving the
result view, and on `pagehide`. Deleting an entry stops later saves for that
job.

## Storage

`js/history.js` (`JobHistory`) uses IndexedDB database `mw-history`:

- `entries`: list rows (name, method, speed, count, dates, PNG thumbnail,
  approximate size). Listing reads only this store.
- `jobs`: the record above, keyed by the same id.

Result buffers of 64 KiB or more (source and preview pixels, for example) are
stored gzip-compressed with `CompressionStream`, which is lossless; `_png`
buffers are already compressed and kept as they are. Compressed copies are
cached per buffer so edits do not compress the unchanged pixels again.
`navigator.storage.persist()` is requested after the first save so the
browser does not evict History under storage pressure.

Measured sizes (Primitives, Turbo): 200 shapes of a 1024 × 602 PNG take about
0.5 MB; 2000 shapes of a 768 × 512 photo (618 KB PNG) take about 3.1 MB. Size grows with the shape count, the source size and, for GIF/video,
the frame count. Save failures (for example a full quota) are shown in the
card; nothing is dropped silently.

## Opening

Opening an entry recreates a finished job (`openHistory`) with the stored
file, config and result, adds it to the job list and shows the result. If the
entry's job is already in the list, that job is shown instead. Exports, edits
and Re-process work as for a freshly fitted result.

Tests: `tests/primeval/run-history.cjs` (in `npm run test:browser`).
