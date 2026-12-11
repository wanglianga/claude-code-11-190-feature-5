// Glyph map + Identity-H encoding for the card PDF's embedded CJK font.
//
// The map is produced at build time by tools/build-font.mjs and fetched with the
// font. It lets the PDF writer lay out and encode text without any font library
// at runtime.

export interface GlyphInfo {
  gid: number;
  w: number; // advance width in 1000-unit em
}

export interface GlyphMap {
  upem: number;
  ascent: number;
  descent: number;
  glyphs: Record<string, GlyphInfo>; // by single code point
  widths: number[]; // advance width by glyph id
  toUnicode: Record<string, number>; // glyph id → code point
}

function lookup(map: GlyphMap, ch: string): GlyphInfo | undefined {
  return map.glyphs[ch] ?? map.glyphs[String(ch.codePointAt(0))];
}

/** Width of `text` at `size` pt. */
export function textWidth(map: GlyphMap, text: string, size: number): number {
  let units = 0;
  for (const ch of text) {
    const g = lookup(map, ch);
    units += g ? g.w : 500;
  }
  return (units / 1000) * size;
}

/** Hex string of 2-byte glyph ids (Identity-H), falling back to gid 0. */
export function encodeIdentityH(map: GlyphMap, text: string): string {
  let out = "";
  for (const ch of text) {
    const g = lookup(map, ch);
    const gid = g ? g.gid : 0;
    out += gid.toString(16).padStart(4, "0").toUpperCase();
  }
  return out;
}
