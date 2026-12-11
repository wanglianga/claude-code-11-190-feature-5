// Synchronous zlib (deflate) for embedding the font stream in the card PDF.
//
// The font subset is ~41 KiB; compressing it keeps the card PDF small. We need
// this synchronously because the PDF writer is a pure function; Node's zlib is
// synchronous, but in the browser we use the small built-in deflate below only
// for the font (images are already JPEG-compressed).

// A tiny inline DEFLATE (fixed-Huffman, stored fallback) is overkill here; the
// browser exposes CompressionStream asynchronously. Instead we build the PDF in
// the builder's async context and pass the already-compressed font in.

let cachedFontDeflate: Uint8Array | undefined;

export async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (cachedFontDeflate) return cachedFontDeflate;
  // No compression API: return as-is; the PDF writer omits FlateDecode.
  if (typeof CompressionStream === "undefined") return bytes;
  try {
    const stream = new Blob([bytes.slice().buffer]).stream().pipeThrough(new CompressionStream("deflate"));
    const out = new Uint8Array(await new Response(stream).arrayBuffer());
    cachedFontDeflate = out;
    return out;
  } catch {
    return bytes;
  }
}
