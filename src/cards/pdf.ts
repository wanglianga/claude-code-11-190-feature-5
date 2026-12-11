// Minimal PDF writer for the figure card.
//
// Replaces pdf-lib (which took ~1.3 s to subset the font and serialise on the
// kiosk's main thread). Here the three panel JPEGs are embedded directly as
// DCTDecode XObjects — no re-encoding — and the pre-subset CJK font is embedded
// as an Identity-H CID font, so the card shows the captions AND carries them as
// extractable text. Building the whole file is a few array copies.
//
// Text layout uses the glyph map emitted by tools/build-font.mjs (char → glyph
// id + advance width), so no font library is needed at runtime.

import type { GlyphMap } from "./fontmap";
import { textWidth, encodeIdentityH } from "./fontmap";

export interface PanelImage {
  key: "whole" | "guard" | "impeller";
  bytes: Uint8Array;
  width: number;
  height: number;
}

export interface CardPdfMeta {
  model: "A" | "B";
  pumpName: string;
  code: string;
  kind: string;
  handle: string;
  bolts: string;
  bladeName: string;
  bladeCount: number;
  issuedAt: string;
  serial: string;
  captions: { whole: string; guard: string; impeller: string };
}

export interface CardAssets {
  font: Uint8Array;
  /** Font is zlib-deflated; the stream dict declares FlateDecode when true. */
  fontCompressed: boolean;
  glyphMap: GlyphMap;
}

const PAGE_W = 842;
const PAGE_H = 595;
const MARGIN = 34;
const GUTTER = 18;
const TOP_PAD = 48;
const BOTTOM_PAD = 40;
// Panel aspect (matches PANEL_PIXELS 360×240) and caption band height.
const PANEL_ASPECT_W = 360;
const PANEL_ASPECT_H = 240;
const CAPTION_H = 52;

export function buildCardPdf(meta: CardPdfMeta, panels: PanelImage[], assets: CardAssets): Uint8Array {
  const { glyphMap } = assets;

  // --- content stream ---
  const content: string[] = [];
  const setRGB = (r: number, g: number, b: number) =>
    `${(r / 255).toFixed(3)} ${(g / 255).toFixed(3)} ${(b / 255).toFixed(3)} rg`;

  // header
  content.push("q");
  content.push(setRGB(26, 51, 64));
  drawText(content, glyphMap, "水泵拆装图卡", MARGIN, PAGE_H - MARGIN - 24, 19);
  content.push(setRGB(93, 112, 124));
  drawText(content, glyphMap, `${meta.pumpName} · ${meta.code} · ${meta.kind} · ${meta.bladeName} ${meta.bladeCount} 片`,
    MARGIN + 150, PAGE_H - MARGIN - 21, 11);
  const rightText = `签发 ${meta.issuedAt} · 编号 ${meta.serial}`;
  const rightW = textWidth(glyphMap, rightText, 9.5);
  content.push(setRGB(110, 126, 136));
  drawText(content, glyphMap, rightText, PAGE_W - MARGIN - rightW, PAGE_H - MARGIN - 20, 9.5);
  // rule
  content.push(`${(0.2).toFixed(3)} 0.51 0.52 RG 0.8 w`);
  content.push(`${MARGIN} ${PAGE_H - MARGIN - 32} m ${PAGE_W - MARGIN} ${PAGE_H - MARGIN - 32} l S`);

  // panels
  const cw = (PAGE_W - MARGIN * 2 - GUTTER * 2) / 3;
  const areaTop = PAGE_H - MARGIN - TOP_PAD;
  const areaBottom = MARGIN + BOTTOM_PAD;
  // Image size: fill the cell width at the panel's native 3:2 aspect.
  const imgW = cw;
  const imgH = cw * (PANEL_ASPECT_H / PANEL_ASPECT_W);
  const blockH = imgH + CAPTION_H;
  // Centre the image+caption block in the available band.
  const blockTop = areaTop - Math.max(0, (areaTop - areaBottom - blockH) / 2);
  const order: PanelImage["key"][] = ["whole", "guard", "impeller"];
  const images = order.map((key) => panels.find((p) => p.key === key));

  for (let i = 0; i < order.length; i++) {
    const key = order[i];
    const x = MARGIN + i * (cw + GUTTER);
    const imgY = blockTop - imgH;
    // frame tightly around the image
    content.push(setRGB(238, 244, 246));
    content.push(`${x - 4} ${imgY - 4} ${cw + 8} ${imgH + 8} re f`);
    content.push(`${(0.74).toFixed(3)} 0.81 0.85 RG 1 w`);
    content.push(`${x - 4} ${imgY - 4} ${cw + 8} ${imgH + 8} re S`);
    const img = images[i];
    if (img) {
      const scale = Math.min(imgW / img.width, imgH / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      const ix = x + (cw - w) / 2;
      const iy = imgY + (imgH - h) / 2;
      content.push("q");
      content.push(`${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${ix.toFixed(2)} ${iy.toFixed(2)} cm`);
      content.push(`/Im${i + 1} Do`);
      content.push("Q");
    }
    // caption just below the image
    const n = i + 1;
    content.push("BT");
    content.push(setRGB(18, 35, 46));
    drawTextRaw(content, glyphMap, `${n}  ${meta.captions[key]}`, x + 2, imgY - 20, 12.5);
    content.push(setRGB(76, 97, 110));
    drawTextRaw(content, glyphMap, captionSubline(meta, key), x + 2, imgY - 34, 9);
    content.push("ET");
  }

  // footer
  content.push(setRGB(115, 132, 145));
  drawText(content, glyphMap,
    "同一外形，不同内部 · 横排三幅：整机 / 拆开护罩 / 叶轮特写 · 本卡按签发时的水泵与步骤绘制",
    MARGIN, MARGIN - 14, 8.5);
  content.push("Q");

  // --- assemble objects ---
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (data: string | Uint8Array) => {
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };

  const catalogId = 1;
  const pagesId = 2;
  const pageId = 3;
  const fontId = 4;
  const descId = 5;
  const cidId = 6;
  const fontFileId = 7;
  const contentId = 8;
  const toUnicodeId = 9;
  const imgIds = [10, 11, 12];

  const contentBytes = enc.encode(content.join("\n"));
  const widths = glyphMap.widths;
  const wArray = widths.map((w, i) => `${i} [${w}]`).join(" ");

  // write out with computed xref
  push("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
  const objOffsets: number[] = [];
  const writeObj = (id: number, body: string) => {
    objOffsets[id] = length;
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };
  const writeStreamObj = (id: number, dict: string, stream: Uint8Array) => {
    objOffsets[id] = length;
    push(`${id} 0 obj\n<< ${dict} /Length ${stream.length} >>\nstream\n`);
    push(stream);
    push("\nendstream\nendobj\n");
  };

  writeObj(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  writeObj(pagesId, `<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
  writeObj(pageId,
    `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
    `/Resources << /Font << /F1 ${fontId} 0 R >> /XObject << /Im1 ${imgIds[0]} 0 R /Im2 ${imgIds[1]} 0 R /Im3 ${imgIds[2]} 0 R >> >> ` +
    `/Contents ${contentId} 0 R >>`);
  writeObj(fontId,
    `<< /Type /Font /Subtype /Type0 /BaseFont /WQYCard /Encoding /Identity-H ` +
    `/DescendantFonts [${cidId} 0 R] /ToUnicode ${toUnicodeId} 0 R >>`);
  writeObj(descId,
    `<< /Type /FontDescriptor /FontName /WQYCard /Flags 4 /FontBBox [0 ${glyphMap.descent} 1000 ${glyphMap.ascent}] ` +
    `/ItalicAngle 0 /Ascent ${glyphMap.ascent} /Descent ${glyphMap.descent} /CapHeight ${glyphMap.ascent} /StemV 80 ` +
    `/FontFile2 ${fontFileId} 0 R >>`);
  writeObj(cidId,
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /WQYCard /CIDSystemInfo ` +
    `<< /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descId} 0 R ` +
    `/DW 500 /W [${wArray}] >>`);

  writeStreamObj(fontFileId,
    `/Length1 ${assets.font.length}${assets.fontCompressed ? " /Filter /FlateDecode" : ""}`,
    assets.font);
  // content stream (uncompressed is fine; it's tiny)
  writeStreamObj(contentId, "", contentBytes);
  // ToUnicode CMap: lets any PDF reader select/copy the captions as real text.
  writeStreamObj(toUnicodeId, "", enc.encode(buildToUnicode(glyphMap)));

  for (let i = 0; i < order.length; i++) {
    const img = images[i];
    const id = imgIds[i];
    if (!img) {
      // 1x1 white fallback
      writeStreamObj(id, "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8", Uint8Array.from([255, 255, 255]));
      continue;
    }
    writeStreamObj(id,
      `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
      img.bytes);
  }

  const xrefAt = length;
  const maxObj = Math.max(...objOffsets.keys()) + 1;
  let xref = `xref\n0 ${maxObj}\n0000000000 65535 f \n`;
  for (let id = 1; id < maxObj; id++) {
    const off = objOffsets[id] ?? 0;
    xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size ${maxObj} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  // concat
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

function captionSubline(meta: CardPdfMeta, key: PanelImage["key"]): string {
  return key === "whole" ? `护罩握把 ${meta.handle} · 护罩螺栓 ${meta.bolts} · 铭牌 ${meta.code}`
    : key === "guard" ? `护罩已拆开 · 露出${meta.bladeName}与轴`
      : `${meta.bladeName} · ${meta.bladeCount} 片 · 轮毂 · 轴`;
}

/** Draw identity-H text; sets colour by caller beforehand. */
function drawText(out: string[], glyphMap: GlyphMap, text: string, x: number, y: number, size: number) {
  out.push("BT");
  drawTextRaw(out, glyphMap, text, x, y, size);
  out.push("ET");
}

function drawTextRaw(out: string[], glyphMap: GlyphMap, text: string, x: number, y: number, size: number) {
  const hex = encodeIdentityH(glyphMap, text);
  out.push(`/F1 ${size} Tf`);
  out.push(`1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm`);
  out.push(`<${hex}> Tj`);
}

/** CMaps mapping the 2-byte glyph ids to their Unicode code points. */
function buildToUnicode(glyphMap: GlyphMap): string {
  const entries = Object.entries(glyphMap.toUnicode)
    .map(([gid, cp]) => [Number(gid), cp] as [number, number])
    .filter(([, cp]) => cp > 0 && cp <= 0xffff)
    .sort((a, b) => a[0] - b[0]);
  const hex = (n: number, width: number) => n.toString(16).padStart(width, "0").toUpperCase();
  const chunks: string[] = [];
  for (let i = 0; i < entries.length; i += 100) {
    const slice = entries.slice(i, i + 100);
    chunks.push(`${slice.length} beginbfchar\n` +
      slice.map(([gid, cp]) => `<${hex(gid, 4)}> <${hex(cp, 4)}>`).join("\n") +
      "\nendbfchar");
  }
  return `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
${chunks.join("\n")}
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
}
