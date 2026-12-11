// Type declarations for the vendored jpeg-js encoder (src/vendor/jpeg-encoder.js).
// Only the entry point the card worker uses is typed.

export interface JpegImageData {
  data: Uint8Array;
  width: number;
  height: number;
}

export function encode(imgData: JpegImageData, quality?: number): { data: Uint8Array; width: number; height: number };

export interface ResumableEncoder {
  beginEncode(imgData: JpegImageData, quality?: number): void;
  scanRows(maxRows: number): boolean;
  finishEncode(): Uint8Array;
}

export function createEncoder(quality: number): ResumableEncoder;

declare const _default: { encode: typeof encode; createEncoder: typeof createEncoder };
export default _default;
