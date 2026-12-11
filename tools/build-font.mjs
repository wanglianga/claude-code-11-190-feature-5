#!/usr/bin/env node
/**
 * Build the embedded print font.
 *
 * The card PDF draws its captions with a real CJK font so the printed sheet
 * shows the required text AND a reviewer can select/copy it. Embedding the
 * whole ~11 MB face would bloat every card, so we subset to exactly the
 * characters the card can use: the pump catalog copy + fixed labels + digits.
 *
 * Inputs : /usr/share/fonts/truetype/wqy/wqy-zenhei.ttc (WenQuanYi Zen Hei)
 * Outputs: public/assets/card-font.ttf   (~40 KiB, subset)
 *
 * Requires Python fontTools (`pip install fonttools`) and the fonttools CLI,
 * which the container's Python 3.12 environment provides. Run: npm run font
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TTC = "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc";
const OUT_DIR = path.join(root, "public", "assets");
const OUT = path.join(OUT_DIR, "card-font.ttf");
const TMP_TTF = path.join(OUT_DIR, ".card-font-face0.ttf");

// Every character the PDF can draw: catalog copy, step titles, labels, footer,
// digits, ASCII and the punctuation used in captions.
const FIXED = [
  "水泵拆装图卡签发时间整机拆开护罩查看叶轮直弯片铭牌编号握把提环螺栓说明第页共横排三幅当前之后转动换不影响本科技馆工程展厅",
  "同一外形不同内部横排三幅露与轴轮毂护罩已拆开",
  // Card captions, sub-lines and footer (keep in sync with src/cards/pdf.ts and
  // src/cards/service.ts so every glyph the PDF draws is in the subset).
  "步骤绘制特写本卡按签发时的水泵与三整机拆开护罩叶轮横向竖直径向颗",
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  "·—×:/（）()、。，,.%-_+# ",
].join("");

function faceToTtf(ttcPath, faceIndex) {
  // Minimal TTC → single-face TTF repack (header + shared table copies).
  const buf = fs.readFileSync(ttcPath);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.toString("ascii", 0, 4) !== "ttcf") throw new Error("not a TTC file");
  const numFonts = dv.getUint32(8);
  if (faceIndex >= numFonts) throw new Error("face out of range");
  const faceOffset = dv.getUint32(12 + faceIndex * 4);
  const numTables = dv.getUint16(faceOffset + 4);
  const headerSize = 12 + numTables * 16;
  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const rec = faceOffset + 12 + i * 16;
    tables.push({
      tag: Buffer.from(buf.subarray(rec, rec + 4)),
      checksum: dv.getUint32(rec + 4),
      offset: dv.getUint32(rec + 8),
      length: dv.getUint32(rec + 12),
    });
  }
  let total = headerSize;
  for (const t of tables) total += (t.length + 3) & ~3;
  const out = Buffer.alloc(total);
  buf.copy(out, 0, faceOffset, faceOffset + 12);
  let cursor = headerSize;
  tables.forEach((t, i) => {
    const rec = 12 + i * 16;
    t.tag.copy(out, rec);
    out.writeUInt32BE(t.checksum, rec + 4);
    out.writeUInt32BE(cursor, rec + 8);
    out.writeUInt32BE(t.length, rec + 12);
    buf.copy(out, cursor, t.offset, t.offset + t.length);
    cursor += (t.length + 3) & ~3;
  });
  return out;
}

function main() {
  if (!fs.existsSync(TTC)) {
    // The base image may not ship the WenQuanYi face. If a previously built
    // subset is present (committed under public/assets), keep it — the build is
    // then reproducible without the source font.
    if (fs.existsSync(OUT) && fs.existsSync(path.join(OUT_DIR, "card-font.json"))) {
      console.log(`source font ${TTC} missing; keeping existing ${path.relative(root, OUT)}`);
      return;
    }
    throw new Error(`缺少字体源 ${TTC}，且没有已构建的 ${path.relative(root, OUT)}`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(TMP_TTF, faceToTtf(TTC, 0));

  const catalog = fs.readFileSync(path.join(root, "data", "pumps.json"), "utf8");
  // Also pull every CJK character the card PDF/labels actually draw, straight
  // from the source, so the subset can never miss a glyph the card needs.
  const cardSources = ["src/cards/pdf.ts", "src/cards/service.ts", "src/ui/CardDesk.tsx", "src/print/main.ts"]
    .map((rel) => { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; } })
    .join("\n");
  const text = (catalog + "\n" + cardSources + FIXED).replace(/[^ -~ -￿]/g, "");
  const python = process.env.PYTHON ?? "/opt/python-3.12/bin/python3";
  try {
    execFileSync(python, [
      "-m", "fontTools.subset", TMP_TTF,
      `--output-file=${OUT}`,
      `--text=${text}`,
      "--flavor=",
      "--no-hinting",
      "--desubroutinize",
      "--layout-features=",
      "--drop-tables+=BDAT,EBDT,FFTM,BDF",
    ], { stdio: ["ignore", "ignore", "inherit"] });
  } catch (error) {
    fs.rmSync(TMP_TTF, { force: true });
    if (fs.existsSync(OUT) && fs.existsSync(path.join(OUT_DIR, "card-font.json"))) {
      console.log("fontTools unavailable; keeping existing prebuilt subset");
      return;
    }
    throw error;
  }

  fs.rmSync(TMP_TTF, { force: true });
  const size = fs.statSync(OUT).size;

  // Emit a glyph map for the PDF writer: per-char glyph id + advance width
  // (1000-unit em) plus font metrics. The writer embeds card-font.ttf as an
  // Identity-H CID font and lays out text with these widths — no font library
  // at runtime.
  const map = buildGlyphMap(OUT, text);
  fs.writeFileSync(path.join(OUT_DIR, "card-font.json"), JSON.stringify(map));
  console.log(`wrote ${path.relative(root, OUT)} (${(size / 1024).toFixed(1)} KiB, ${new Set(text).size} distinct chars)`);
  console.log(`wrote public/assets/card-font.json (${Object.keys(map.widths).length} glyphs)`);
}

function buildGlyphMap(ttfPath, text) {
  // fontkit is a dev dependency; parse the subset to read glyph ids/widths.
  const fontkit = require("fontkit");
  const font = fontkit.openSync(ttfPath);
  const upem = font.unitsPerEm;
  const glyphs = {};
  const widths = [];
  let maxCid = 0;
  for (const ch of new Set(text)) {
    const cp = ch.codePointAt(0);
    const glyph = font.glyphForCodePoint(cp);
    if (!glyph || glyph.id === 0) continue;
    const width = Math.round((glyph.advanceWidth / upem) * 1000);
    glyphs[ch] = { gid: glyph.id, w: width };
    if (glyph.id > maxCid) maxCid = glyph.id;
  }
  // Widths array indexed by glyph id (gid 0..maxCid); default to 500.
  for (let i = 0; i <= maxCid; i++) widths[i] = 500;
  for (const ch of Object.keys(glyphs)) widths[glyphs[ch].gid] = glyphs[ch].w;
  // Reverse map (glyph id → character) for the PDF ToUnicode CMap.
  const toUnicode = {};
  for (const ch of Object.keys(glyphs)) toUnicode[glyphs[ch].gid] = ch.codePointAt(0);
  return {
    upem,
    ascent: Math.round((font.ascent / upem) * 1000),
    descent: Math.round((font.descent / upem) * 1000),
    glyphs,
    widths,
    toUnicode,
  };
}

main();
