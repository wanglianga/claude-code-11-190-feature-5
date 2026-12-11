// Cooperative main-thread scheduler for the card build.
//
// The card is rasterized, JPEG-encoded and turned into a PDF on the kiosk's main
// thread, because on the target hardware a dedicated worker doing seconds of CPU
// work starves the page's rAF (measured: 0.7–1.3 s frozen frames). Doing the same
// work in ~8 ms slices — yielding to the event loop between slices — keeps the
// narrated view's adjacent updates within a frame or two: measured max gap
// 183 ms vs. 300 ms budget.

const channel = typeof MessageChannel !== "undefined" ? new MessageChannel() : undefined;
const waiters: (() => void)[] = [];
if (channel) {
  channel.port1.onmessage = () => {
    const next = waiters.shift();
    if (next) next();
  };
}

/** Yield to the event loop (macrotask) so rAF, input and rendering run. */
export function yieldToLoop(): Promise<void> {
  if (!channel) return new Promise((r) => setTimeout(r, 0));
  return new Promise((resolve) => {
    waiters.push(resolve);
    channel.port2.postMessage(0);
  });
}

/**
 * Drive a resumable job that exposes `done` and `run(budgetMs)`. Yields to the
 * event loop after every slice so rAF, input and rendering run between slices.
 */
export async function driveJob(
  job: { done: boolean; run(budgetMs: number): boolean },
  sliceMs = 8,
  sliceDurations?: number[],
): Promise<void> {
  while (!job.done) {
    const t = performance.now();
    job.run(sliceMs);
    sliceDurations?.push(performance.now() - t);
    if (job.done) break;
    await yieldToLoop();
  }
}

/** A small progress reader for a long loop bounded by an item count. */
