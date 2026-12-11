// Card signing service.
//
// Signing snapshots the *displayed* identity at tap time (model, step, labels),
// resolves that pump's meshes, then builds the card on the main thread in short
// time slices (see builder.ts). From the snapshot onward neither rotating the
// turntable nor switching pumps can change what gets printed — the build reads
// only the immutable copy it was handed. The narrated view is never forced to
// jump steps or angles by a build.

import type { Controller, Exhibit, ViewSnapshot } from "../core/controller";
import { telemetry } from "../core/telemetry";
import { buildCard, warmCard } from "./builder";
import { deflate } from "./deflate";
import type { CardPdfMeta } from "./pdf";
import type { GlyphMap } from "./fontmap";
import type { CardRecord } from "./store";
import { putCard } from "./store";

export interface CardProgress {
  phase: "idle" | "preparing" | "rendering" | "building" | "done" | "error";
  message: string;
}

export interface CardResult {
  record: CardRecord;
  /** object URL of the PDF, for immediate preview/download. */
  pdfUrl: string;
}

export interface SignOptions {
  onProgress?(progress: CardProgress): void;
}

function pad(n: number, w = 2) {
  return String(n).padStart(w, "0");
}

/** Sortable id: ISO timestamp + serial, so lexical order == signing order. */
function makeId(now: Date, serial: string): string {
  return `${now.toISOString().replace(/[-:.TZ]/g, "")}-${serial}`;
}

function formatTime(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function snapshotMeta(exhibit: Exhibit, view: ViewSnapshot, now: Date, serial: string): CardPdfMeta {
  const model = view.displayed.model;
  const bladeName = exhibit.blade.name;
  const count = exhibit.blade.count;
  const captions = {
    whole: `整机 · ${model} 型 ${exhibit.code}`,
    guard: `拆开护罩 · ${model} 型`,
    impeller: `叶轮特写 · ${bladeName} ${count} 片`,
  };
  return {
    model,
    pumpName: exhibit.name,
    code: exhibit.code,
    kind: exhibit.kind,
    handle: exhibit.description.handle,
    bolts: exhibit.description.bolts,
    bladeName,
    bladeCount: count,
    issuedAt: formatTime(now),
    serial,
    captions,
  };
}

export class CardService {
  private fonts: { regular: Uint8Array; bold: Uint8Array } | undefined;
  private glyphMap: GlyphMap | undefined;
  private fontsPromise: Promise<void> | undefined;
  private serialCounter = 0;
  private knownFragments = new Set<string>();
  lastIssuedSerial: string | undefined;
  lastReadyMs: number | undefined;
  lastSignAt: number | undefined;

  constructor(private controller: Controller) {}

  /** Warm the font subset + encoder + raster JIT so the first signing is quick. */
  warm(): void {
    void this.ensureFonts().then(() => {
      // Pre-deflate the font stream so the PDF build doesn't pay it on first sign.
      if (this.fonts) void deflate(this.fonts.regular).catch(() => {});
    }).catch(() => {});
    // Warm the rasterizer on the real meshes as soon as the current pump's
    // impeller fragment is resident. Poll from mount (not a fixed delay) so it
    // finishes well before the first signing even on a loaded machine.
    let tries = 0;
    const attempt = () => {
      const frags = this.controller.residentFragments();
      if (!frags && tries++ < 60) { setTimeout(attempt, 150); return; }
      try { warmCard(frags); } catch { /* best effort */ }
    };
    setTimeout(attempt, 200);
  }

  private ensureFonts(): Promise<void> {
    if (this.fontsPromise) return this.fontsPromise;
    this.fontsPromise = (async () => {
      const [bytes, mapBytes] = await Promise.all([
        fetchVersioned("card-font.ttf"),
        fetchVersioned("card-font.json"),
      ]);
      this.fonts = { regular: bytes, bold: bytes };
      this.glyphMap = JSON.parse(new TextDecoder().decode(mapBytes)) as GlyphMap;
    })();
    return this.fontsPromise;
  }

  /** Sign a figure card from the currently displayed identity. */
  async sign(view: ViewSnapshot, options: SignOptions = {}): Promise<CardResult> {
    const signAt = performance.now();
    this.lastSignAt = signAt;
    telemetry.beginCardSign();
    const report = (phase: CardProgress["phase"], message: string) => options.onProgress?.({ phase, message });

    report("preparing", "锁定签发时的水泵与步骤…");
    const exhibit = this.controller.exhibits().find((e) => e.id === view.displayed.model);
    if (!exhibit) throw new Error("找不到签发的水泵资料");
    const now = new Date();
    this.serialCounter += 1;
    const serial = `${exhibit.id}-${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(this.serialCounter, 3)}`;
    const id = makeId(now, serial);
    const meta = snapshotMeta(exhibit, view, now, serial);
    const model = view.displayed.model;

    // Resolve the pump's meshes; may download a sibling but never mutates the
    // live view.
    const meshes = await this.controller.loadForCard(model);
    if (!meshes) throw new Error("无法读取水泵模型");
    await this.ensureFonts();

    report("rendering", "绘制整机 / 拆开护罩 / 叶轮三幅…");
    const pumpAtSign = this.controller.snapshot().model;
    const homeRaw = meshes.home.raw.slice(0);
    const detailRaw = meshes.detail.raw.slice(0);
    const queryBytes = this.bytesForCard(model, homeRaw.byteLength, detailRaw.byteLength);

    report("building", "写入图卡…");
    const { panels, pdf, maxSliceMs } = await buildCard({
      model,
      homeRaw,
      detailRaw,
      meta,
      fonts: this.fonts!,
      glyphMap: this.glyphMap!,
      onProgress: (phase) => {
        if (phase === "raster") report("rendering", "绘制整机 / 拆开护罩 / 叶轮三幅…");
        else report("building", "写入图卡…");
      },
    });

    const pdfUrl = URL.createObjectURL(new Blob([pdf.slice().buffer], { type: "application/pdf" }));
    const readyAt = performance.now();
    const readyMs = readyAt - signAt;
    const pumpSwitchedDuring = this.controller.snapshot().model !== pumpAtSign;
    const record: CardRecord = {
      id,
      issuedAt: now.toISOString(),
      serial,
      model,
      meta,
      panels,
      pdf,
      readyMs,
    };
    try {
      await putCard(record);
    } catch (error) {
      // Archive failure must not lose the just-signed card; keep the preview.
      console.warn("卡片归档失败", error);
    }
    this.lastIssuedSerial = serial;
    this.lastReadyMs = readyMs;
    telemetry.finishCardSign({
      serial, model, signAt, readyAt, pdfBytes: pdf.byteLength, queryBytes, pumpSwitchedDuring, maxSliceMs,
    });
    telemetry.logEvent("sign", `签发图卡 ${serial}`, pdf.byteLength, readyMs);
    report("done", `图卡 ${serial} 已签发`);
    return { record, pdfUrl };
  }

  /**
   * Exhibit data this signing had to download. Home/impeller already resident
   * cost nothing; only a *new* pump fetched for this card adds bytes.
   */
  private bytesForCard(model: "A" | "B", home: number, detail: number): number {
    let bytes = 0;
    if (!this.knownFragments.has(`${model}:home`)) bytes += home;
    if (!this.knownFragments.has(`${model}:detail`)) bytes += detail;
    this.knownFragments.add(`${model}:home`);
    this.knownFragments.add(`${model}:detail`);
    return bytes;
  }
}

async function fetchVersioned(path: string): Promise<Uint8Array> {
  const response = await fetch(new URL(path, import.meta.url).href, { cache: "force-cache" });
  if (!response.ok) throw new Error(`字体读取失败 ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

