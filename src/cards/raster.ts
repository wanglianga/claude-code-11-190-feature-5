// Offline software rasterizer for the figure cards.
//
// The card must be drawn while the live 3D view is being rotated, and it must
// not stall it. A second WebGL context — even in a worker — contends for the
// single GPU process (on software GL the shader compile and uploads block the
// visitor's frames for seconds). So the card is rasterized on the CPU from the
// same PMP3 mesh data, with framing matched to the live camera. No GPU, no
// second context: the live view keeps its own cadence untouched.
//
// Output is a top-down RGB buffer that the worker hands to a 2D canvas for JPEG
// encoding. Shading mirrors renderer.ts (same key light, rim, metal spec) so a
// card panel looks like the model on the kiosk.

import type { MeshContainer, PartRecord } from "../core/mesh";
import { FLAG_ATTACH_GUARD, FLAG_METAL } from "../core/mesh";
import type { CameraSpec } from "../core/renderer";

export interface RasterPanel {
  model: "A" | "B";
  home: MeshContainer;
  detail: MeshContainer;
  angle: number;
  guardOpen: number;
  camera: CameraSpec;
  width: number;
  height: number;
}

const BG_TOP: [number, number, number] = [22, 48, 62];
const BG_BOTTOM: [number, number, number] = [8, 18, 25];
const LIGHT: [number, number, number] = normalize([-0.45, 0.78, 0.75]);

function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export class Raster {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8ClampedArray;
  readonly depth: Float32Array;
  readonly projScratch: Float64Array[] = [new Float64Array(2), new Float64Array(2), new Float64Array(2)];

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.rgb = new Uint8ClampedArray(width * height * 3);
    this.depth = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      const t = y / Math.max(1, height - 1);
      const r = BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t;
      const g = BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t;
      const b = BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        this.rgb[i] = r; this.rgb[i + 1] = g; this.rgb[i + 2] = b;
      }
    }
    this.depth.fill(Infinity);
    // Brighten a soft radial halo behind the pump, like the live viewport.
    const cx = width * 0.46, cy = height * 0.42, rad = Math.min(width, height) * 0.62;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const d = Math.hypot((x - cx) / rad, (y - cy) / rad);
        if (d > 1) continue;
        const k = (1 - d) * (1 - d) * 0.16;
        const i = (y * width + x) * 3;
        this.rgb[i] += 26 * k; this.rgb[i + 1] += 40 * k; this.rgb[i + 2] += 44 * k;
      }
    }
  }

  /** Build the view+projection transform (column-major 4x4). */
  static viewProjection(camera: CameraSpec, width: number, height: number): Float32Array {
    const view = lookAt(camera.eye, camera.target);
    const aspect = width / Math.max(1, height);
    const proj = perspective(camera.fovY, aspect, 0.3, 12);
    return mul(proj, view);
  }

  /**
   * Rasterize a triangle, first subdividing it if its screen bounding box is
   * large. A single triangle spanning most of the panel scans ~100k pixels in
   * one call — a multi-hundred-ms task under CPU throttling. Splitting it into a
   * finer mesh of small pieces keeps each synchronous piece bounded, so the
   * caller's per-slice deadline holds.
   */
  triangleSubdivided(
    wpos: Float32Array, wnrm: Float32Array, ia: number, ib: number, ic: number,
    mvp: Float32Array, eye: readonly number[], color: readonly number[], metal: number,
  ): void {
    // Estatimate screen area cheaply from world-space edge lengths × distance.
    const screenArea = this.screenArea(wpos, ia, ib, ic, mvp);
    if (screenArea <= 256) { // ~16×16 px: cheap enough to do whole
      this.triangle(wpos, wnrm, ia, ib, ic, mvp, eye, color, metal);
      return;
    }
    // Midpoint subdivision (3→4 triangles), recursive but bounded by area.
    const A = [wpos[ia * 3], wpos[ia * 3 + 1], wpos[ia * 3 + 2]];
    const Bv = [wpos[ib * 3], wpos[ib * 3 + 1], wpos[ib * 3 + 2]];
    const Cv = [wpos[ic * 3], wpos[ic * 3 + 1], wpos[ic * 3 + 2]];
    const NA = [wnrm[ia * 3], wnrm[ia * 3 + 1], wnrm[ia * 3 + 2]];
    const NB = [wnrm[ib * 3], wnrm[ib * 3 + 1], wnrm[ib * 3 + 2]];
    const NC = [wnrm[ic * 3], wnrm[ic * 3 + 1], wnrm[ic * 3 + 2]];
    const AB = mid(A, Bv), BC = mid(Bv, Cv), CA = mid(Cv, A);
    const NAB = midN(NA, NB), NBC = midN(NB, NC), NCA = midN(NC, NA);
    this.triangleArrays(A, NA, AB, NAB, CA, NCA, mvp, eye, color, metal);
    this.triangleArrays(AB, NAB, Bv, NB, BC, NBC, mvp, eye, color, metal);
    this.triangleArrays(CA, NCA, BC, NBC, Cv, NC, mvp, eye, color, metal);
    this.triangleArrays(AB, NAB, BC, NBC, CA, NCA, mvp, eye, color, metal);
  }

  private screenArea(wpos: Float32Array, ia: number, ib: number, ic: number, mvp: Float32Array): number {
    const proj = (i: number, out: Float64Array) => {
      const x = wpos[i * 3], y = wpos[i * 3 + 1], z = wpos[i * 3 + 2];
      const w = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
      if (w <= 1e-4) return false;
      out[0] = ((mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12]) / w * 0.5 + 0.5) * this.width;
      out[1] = (0.5 - (mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13]) / w * 0.5) * this.height;
      return true;
    };
    const scratch = this.projScratch;
    if (!proj(ia, scratch[0]) || !proj(ib, scratch[1]) || !proj(ic, scratch[2])) return Infinity;
    const a = scratch[0], b = scratch[1], c = scratch[2];
    return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5;
  }

  /** Triangle from raw arrays + indices → delegates to triangleArrays. */
  triangle(
    wpos: Float32Array, wnrm: Float32Array, ia: number, ib: number, ic: number,
    mvp: Float32Array, eye: readonly number[], color: readonly number[], metal: number,
  ): void {
    this.triangleArrays(
      [wpos[ia * 3], wpos[ia * 3 + 1], wpos[ia * 3 + 2]],
      [wnrm[ia * 3], wnrm[ia * 3 + 1], wnrm[ia * 3 + 2]],
      [wpos[ib * 3], wpos[ib * 3 + 1], wpos[ib * 3 + 2]],
      [wnrm[ib * 3], wnrm[ib * 3 + 1], wnrm[ib * 3 + 2]],
      [wpos[ic * 3], wpos[ic * 3 + 1], wpos[ic * 3 + 2]],
      [wnrm[ic * 3], wnrm[ic * 3 + 1], wnrm[ic * 3 + 2]],
      mvp, eye, color, metal,
    );
  }

  private triangleArrays(
    p0: readonly number[], n0: readonly number[], p1: readonly number[], n1: readonly number[], p2: readonly number[], n2: readonly number[],
    mvp: Float32Array, eye: readonly number[], color: readonly number[], metal: number,
  ): void {
    const ax0 = p0[0], ay0 = p0[1], az0 = p0[2];
    const bx0 = p1[0], by0 = p1[1], bz0 = p1[2];
    const cx0 = p2[0], cy0 = p2[1], cz0 = p2[2];
    const aw = mvp[3] * ax0 + mvp[7] * ay0 + mvp[11] * az0 + mvp[15];
    const bw = mvp[3] * bx0 + mvp[7] * by0 + mvp[11] * bz0 + mvp[15];
    const cw = mvp[3] * cx0 + mvp[7] * cy0 + mvp[11] * cz0 + mvp[15];
    if (aw <= 1e-4 || bw <= 1e-4 || cw <= 1e-4) return;
    const W = this.width, H = this.height;
    const ax = ((mvp[0] * ax0 + mvp[4] * ay0 + mvp[8] * az0 + mvp[12]) / aw * 0.5 + 0.5) * W;
    const ay = (0.5 - (mvp[1] * ax0 + mvp[5] * ay0 + mvp[9] * az0 + mvp[13]) / aw * 0.5) * H;
    const az = mvp[2] * ax0 + mvp[6] * ay0 + mvp[10] * az0 + mvp[14];
    const bx = ((mvp[0] * bx0 + mvp[4] * by0 + mvp[8] * bz0 + mvp[12]) / bw * 0.5 + 0.5) * W;
    const by = (0.5 - (mvp[1] * bx0 + mvp[5] * by0 + mvp[9] * bz0 + mvp[13]) / bw * 0.5) * H;
    const bz = mvp[2] * bx0 + mvp[6] * by0 + mvp[10] * bz0 + mvp[14];
    const cx = ((mvp[0] * cx0 + mvp[4] * cy0 + mvp[8] * cz0 + mvp[12]) / cw * 0.5 + 0.5) * W;
    const cy = (0.5 - (mvp[1] * cx0 + mvp[5] * cy0 + mvp[9] * cz0 + mvp[13]) / cw * 0.5) * H;
    const cz = mvp[2] * cx0 + mvp[6] * cy0 + mvp[10] * cz0 + mvp[14];

    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-6) return;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    if (minX > maxX || minY > maxY) return;

    const invW0 = 1 / aw, invW1 = 1 / bw, invW2 = 1 / cw;
    const z0 = az * invW0, z1 = bz * invW1, z2 = cz * invW2;
    const sign = area > 0 ? 1 : -1;
    const invArea = 1 / area;

    // Flat shading once per face.
    const ex = bx0 - ax0, ey = by0 - ay0, ez = bz0 - az0;
    const fx = cx0 - ax0, fy = cy0 - ay0, fz = cz0 - az0;
    let fnx = ey * fz - ez * fy, fny = ez * fx - ex * fz, fnz = ex * fy - ey * fx;
    const fnl = Math.hypot(fnx, fny, fnz) || 1;
    fnx /= fnl; fny /= fnl; fnz /= fnl;
    const cxw = (ax0 + bx0 + cx0) / 3, cyw = (ay0 + by0 + cy0) / 3, czw = (az0 + bz0 + cz0) / 3;
    let vx = eye[0] - cxw, vy = eye[1] - cyw, vz = eye[2] - czw;
    const vlen = Math.hypot(vx, vy, vz) || 1;
    vx /= vlen; vy /= vlen; vz /= vlen;
    let nx = (n0[0] + n1[0] + n2[0]) / 3;
    let ny = (n0[1] + n1[1] + n2[1]) / 3;
    let nz = (n0[2] + n1[2] + n2[2]) / 3;
    let nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-3) { nx = fnx; ny = fny; nz = fnz; nl = 1; }
    nx /= nl; ny /= nl; nz /= nl;
    const facing = nx * vx + ny * vy + nz * vz;
    if (facing < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const diff = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
    const hx = LIGHT[0] + vx, hy = LIGHT[1] + vy, hz = LIGHT[2] + vz;
    const hl = Math.hypot(hx, hy, hz) || 1;
    const nh = Math.max(0, (nx * hx + ny * hy + nz * hz) / hl);
    const spec = Math.pow(nh, 28) * (0.16 + 0.35 * metal);
    const rim = Math.pow(1 - Math.abs(facing), 3) * 0.28;
    const base = 0.30 + 0.74 * diff + rim;
    const specByte = spec * 255;
    const r = Math.min(255, color[0] * base + specByte);
    const g = Math.min(255, color[1] * base + specByte);
    const bl = Math.min(255, color[2] * base + specByte);

    const rgb = this.rgb;
    const depth = this.depth;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const rowBase = y * W;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * sign;
        if (w0 < 0) continue;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * sign;
        if (w1 < 0) continue;
        const w2 = ((ax - px) * (by - py) - (ay - py) * (bx - px)) * sign;
        if (w2 < 0) continue;
        const l0 = w0 * invArea, l1 = w1 * invArea, l2 = w2 * invArea;
        const iw = l0 * invW0 + l1 * invW1 + l2 * invW2;
        if (iw <= 0) continue;
        const z = (l0 * z0 + l1 * z1 + l2 * z2) / iw;
        const idx = rowBase + x;
        if (z >= depth[idx]) continue;
        depth[idx] = z;
        const o = idx * 3;
        rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = bl;
      }
    }
  }
}

// ---- resumable panel job (yields between triangles) ----
//
// Building a panel is ~60k triangles of pixel work. Done in one call it blocks
// the thread for hundreds of ms — enough to drop the live view's frames. The
// job below rasterizes at most `deadlineMs` of work per `run()` call; the caller
// drives it in small slices, yielding to rAF in between. The result is identical
// to doing it all at once.

interface PartJob {
  part: PartRecord;
  mesh: MeshContainer;
  model: Float32Array;
  wpos: Float32Array;
  wnrm: Float32Array;
  index: number; // next triangle index (absolute)
  end: number;
}

export class PanelJob {
  readonly raster: Raster;
  private mvp: Float32Array;
  private eye: [number, number, number];
  private jobs: PartJob[] = [];
  private jobAt = 0;
  done = false;

  constructor(panel: RasterPanel) {
    this.raster = new Raster(panel.width, panel.height);
    this.mvp = Raster.viewProjection(panel.camera, panel.width, panel.height);
    this.eye = panel.camera.eye;
    const c = Math.cos(panel.angle), s = Math.sin(panel.angle);
    const open = Math.max(0, Math.min(1, panel.guardOpen));
    const guardM = guardMatrix(open);
    const guardMoved = open > 0.02;

    const prepare = (part: PartRecord, mesh: MeshContainer, model: Float32Array) => {
      const verts = mesh.vertexBytes;
      const vStart = part.vertexStart;
      const vCount = part.vertexCount;
      const wpos = new Float32Array(vCount * 3);
      const wnrm = new Float32Array(vCount * 3);
      for (let k = 0; k < vCount; k++) {
        const off = (vStart + k) * 12;
        const lx = readShort(verts, off) * part.scale + part.cx;
        const ly = readShort(verts, off + 2) * part.scale + part.cy;
        const lz = readShort(verts, off + 4) * part.scale + part.cz;
        const nx = readByte(verts, off + 6) / 127;
        const ny = readByte(verts, off + 7) / 127;
        const nz = readByte(verts, off + 8) / 127;
        let mx = lx, my = ly, mz = lz, mnx = nx, mny = ny, mnz = nz;
        if (model !== IDENTITY) {
          [mx, my, mz] = transformPoint3(model, lx, ly, lz);
          [mnx, mny, mnz] = transformDir(model, nx, ny, nz);
        }
        wpos[k * 3] = c * mx + s * mz;
        wpos[k * 3 + 1] = my;
        wpos[k * 3 + 2] = -s * mx + c * mz;
        wnrm[k * 3] = c * mnx + s * mnz;
        wnrm[k * 3 + 1] = mny;
        wnrm[k * 3 + 2] = -s * mnx + c * mnz;
      }
      return { part, mesh, model, wpos, wnrm, index: part.indexStart, end: part.indexStart + part.indexCount };
    };

    // Paint order: bodyside parts first, then internals when the guard is open.
    for (const part of panel.home.parts) {
      const attached = (part.flags & FLAG_ATTACH_GUARD) !== 0;
      const moved = guardMoved && (attached || part.id === 7);
      this.jobs.push(prepare(part, panel.home, moved ? guardM : IDENTITY));
    }
    if (open > 0.55) {
      for (const part of panel.detail.parts) this.jobs.push(prepare(part, panel.detail, IDENTITY));
    }
  }

  /** Rasterize for at most `budgetMs`; returns true when the panel is complete. */
  run(budgetMs: number): boolean {
    if (this.done) return true;
    const deadline = performance.now() + budgetMs;
    while (this.jobAt < this.jobs.length) {
      const job = this.jobs[this.jobAt];
      const { indices } = job.mesh;
      const vStart = job.part.vertexStart;
      const vCount = job.part.vertexCount;
      const baseColor: readonly number[] = job.part.color;
      const metal = (job.part.flags & FLAG_METAL) !== 0 ? 1 : 0;
      while (job.index < job.end) {
        // Process a batch of triangles, then check the clock.
        const batchEnd = Math.min(job.end, job.index + 8);
        for (; job.index < batchEnd; job.index += 3) {
          const a = indices[job.index] - vStart, bIdx = indices[job.index + 1] - vStart, cIdx = indices[job.index + 2] - vStart;
          if (a < 0 || bIdx < 0 || cIdx < 0 || a >= vCount || bIdx >= vCount || cIdx >= vCount) continue;
          this.raster.triangleSubdivided(job.wpos, job.wnrm, a, bIdx, cIdx, this.mvp, this.eye, baseColor, metal);
        }
        if (performance.now() >= deadline) return false;
      }
      this.jobAt++;
      if (performance.now() >= deadline) return false;
    }
    this.done = true;
    return true;
  }
}

// ---- small vector/matrix helpers (mirrors renderer.ts) ----

function mid(a: number[], b: number[]): number[] {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
}
function midN(a: number[], b: number[]): number[] {
  return mid(a, b);
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function readShort(bytes: Uint8Array, off: number): number {
  return (bytes[off] | (bytes[off + 1] << 8)) << 16 >> 16;
}
function readByte(bytes: Uint8Array, off: number): number {
  return (bytes[off] << 24) >> 24;
}

function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}
function lookAt(eye: number[], target: number[]): Float32Array {
  const zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  const zl = Math.hypot(zx, zy, zz) || 1;
  const z = [zx / zl, zy / zl, zz / zl];
  const up = [0, 1, 0];
  let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  const xl = Math.hypot(x[0], x[1], x[2]) || 1;
  x = [x[0] / xl, x[1] / xl, x[2] / xl];
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]),
    -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]),
    -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]),
    1,
  ]);
}
function mul(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      out[i * 4 + j] =
        a[0 + j] * b[i * 4 + 0] + a[4 + j] * b[i * 4 + 1] +
        a[8 + j] * b[i * 4 + 2] + a[12 + j] * b[i * 4 + 3];
    }
  }
  return out;
}
function translation(x: number, y: number, z: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}
function pivot(M: Float32Array, px: number, py: number, pz: number): Float32Array {
  return mul(translation(px, py, pz), mul(M, translation(-px, -py, -pz)));
}
function rotationZ(rad: number): Float32Array {
  const c = Math.cos(rad), s = Math.sin(rad);
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
function guardMatrix(open: number): Float32Array {
  const angle = 2.00 * open;
  return mul(translation(0.0, 0.12 * open, 0.02 * open), pivot(rotationZ(-angle), 0.635, 0.0, 0.0));
}
function transformPoint3(m: Float32Array, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
function transformDir(m: Float32Array, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
}
