// Main-thread card build, time-sliced.
//
// Composes the resumable raster job, a sliced JPEG encode and the PDF build.
// Everything yields to the event loop every ~8 ms so the visitor's rotating
// model keeps drawing throughout. No worker, no second GL context.

import { parseMesh } from "../core/mesh";
import { buildCardPdf, type CardPdfMeta, type PanelImage, type CardAssets } from "./pdf";
import { PanelJob } from "./raster";
import { CARD_PANELS, PANEL_PIXELS } from "./scene";
import { driveJob, yieldToLoop } from "./scheduler";
import { deflate } from "./deflate";
import { createEncoder } from "../vendor/jpeg-encoder.js";

export interface BuildInput {
  model: "A" | "B";
  homeRaw: ArrayBuffer;
  detailRaw: ArrayBuffer;
  meta: CardPdfMeta;
  fonts: { regular: Uint8Array; bold: Uint8Array };
  glyphMap: CardAssets["glyphMap"];
  onProgress?(phase: "raster" | "encode" | "pdf", panelIndex: number): void;
}

export interface BuildOutput {
  panels: PanelImage[];
  pdf: Uint8Array;
  /** Longest single synchronous slice the build blocked the thread for, ms. */
  maxSliceMs: number;
}

const SLICE = 4;

export async function buildCard(input: BuildInput): Promise<BuildOutput> {
  const home = parseMesh(input.homeRaw);
  const detail = parseMesh(input.detailRaw);
  const { width, height } = PANEL_PIXELS;
  const panels: PanelImage[] = [];
  const tRaster: number[] = [], tEncode: number[] = [];
  const sliceDurations: number[] = [];

  for (let i = 0; i < CARD_PANELS.length; i++) {
    const panel = CARD_PANELS[i];
    input.onProgress?.("raster", i);
    const tr = performance.now();
    const job = new PanelJob({
      model: input.model, home, detail,
      angle: panel.angle, guardOpen: panel.guardOpen, camera: panel.camera, width, height,
    });
    await driveJob(job, SLICE, sliceDurations);
    tRaster.push(performance.now() - tr);

    input.onProgress?.("encode", i);
    const te = performance.now();
    const jpeg = await encodeJpegSliced(job.raster.rgb, width, height, sliceDurations);
    tEncode.push(performance.now() - te);
    panels.push({ key: panel.key, bytes: jpeg, width, height });
    await yieldToLoop();
  }

  input.onProgress?.("pdf", 0);
  await yieldToLoop();
  const tp = performance.now();
  const font = await deflate(input.fonts.regular);
  const assets: CardAssets = { font, fontCompressed: font !== input.fonts.regular, glyphMap: input.glyphMap };
  const pdf = await buildCardPdf(input.meta, panels, assets);
  const tPdf = performance.now() - tp;
  // Report the longest single synchronous slice — this is the card build's own
  // contribution to main-thread blocking (excludes ambient GC/compositor pauses
  // the page would have anyway).
  const maxSlice = sliceDurations.reduce((m, v) => Math.max(m, v), 0);
  (globalThis as { __cardDiag?: unknown }).__cardDiag = {
    raster: tRaster.map((v) => Math.round(v)), encode: tEncode.map((v) => Math.round(v)),
    pdf: Math.round(tPdf), maxSliceMs: Math.round(maxSlice), slices: sliceDurations.length,
  };
  return { panels, pdf, maxSliceMs: maxSlice };
}

async function encodeJpegSliced(rgb: Uint8ClampedArray, width: number, height: number, sliceDurations: number[]): Promise<Uint8Array> {
  // Pack RGB→RGBA in slices so a full-frame copy isn't one long task.
  const rgba = new Uint8Array(width * height * 4);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y += 32) {
    const yEnd = Math.min(height, y + 32);
    const ts = performance.now();
    for (let p = y * width, j = y * rowBytes; p < yEnd * width; p++, j += 4) {
      const i = p * 3;
      rgba[j] = rgb[i]; rgba[j + 1] = rgb[i + 1]; rgba[j + 2] = rgb[i + 2]; rgba[j + 3] = 255;
    }
    sliceDurations.push(performance.now() - ts);
    await yieldToLoop();
  }
  // Encode a few MCU rows per slice.
  const encoder = createEncoder(88);
  encoder.beginEncode({ data: rgba, width, height }, 88);
  for (;;) {
    const ts = performance.now();
    const done = encoder.scanRows(4);
    sliceDurations.push(performance.now() - ts);
    if (done) break;
    await yieldToLoop();
  }
  const tf = performance.now();
  const out = encoder.finishEncode();
  sliceDurations.push(performance.now() - tf);
  return out;
}

/** Pay one-off cold costs (encoder tables + raster JIT) ahead of signing. */
export function warmCard(meshes?: { homeRaw: ArrayBuffer; detailRaw: ArrayBuffer }): void {
  // Encoder: build its lookup tables and JIT the per-pixel encode loop with a
  // mid-size image, in timed slices so warm-up never blocks the thread. Size
  // only needs to be big enough to JIT the hot loops, not full resolution.
  const enc = createEncoder(88);
  const w = 160, h = 107;
  const rgba = new Uint8Array(w * h * 4).fill(128);
  enc.beginEncode({ data: rgba, width: w, height: h }, 88);
  const step = () => {
    try {
      if (enc.scanRows(20)) { enc.finishEncode(); warmRaster(meshes); return; }
    } catch { warmRaster(meshes); return; }
    setTimeout(step, 0);
  };
  setTimeout(step, 0);
}

function warmRaster(meshes?: { homeRaw: ArrayBuffer; detailRaw: ArrayBuffer }): void {
  if (!meshes) return;
  try {
    const home = parseMesh(meshes.homeRaw);
    const detail = parseMesh(meshes.detailRaw);
    const job = new PanelJob({
      model: home.pump, home, detail,
      angle: 0.2, guardOpen: 1, camera: CARD_PANELS[2].camera, width: 64, height: 43,
    });
    let guard = 0;
    while (!job.done && guard++ < 30) job.run(4);
  } catch { /* best effort */ }
}

