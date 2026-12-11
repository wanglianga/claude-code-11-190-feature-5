// Telemetry: exact response bodies, stage waits, and the displayed-scene
// identity. The React panel and the automated harness read this same store.

export interface RequestRecord {
  id: number;
  key: string;
  url: string;
  bytes: number;
  startedAt: number;
  finishedAt?: number;
  status: "loading" | "ok" | "error" | "aborted";
  purpose: "manifest" | "first-view" | "impeller" | "sibling" | "other";
  fromCache?: boolean;
}

export interface EventRecord {
  id: number;
  at: number;
  kind: "lap" | "open" | "close" | "revisit" | "switch" | "rapid" | "sign";
  detail: string;
  bytes: number;
  waitMs: number;
}

export interface FrameGap {
  /** Adjacent live-frame interval, ms. */
  gap: number;
  at: number;
  duringCard: boolean;
}

export interface CardMetric {
  id: number;
  serial: string;
  model: string;
  signAt: number;
  readyAt: number;
  readyMs: number;
  /** Longest adjacent live-frame gap observed between signAt and readyAt. */
  maxGapMs: number;
  /** Longest adjacent narrative view-update gap between signAt and readyAt. */
  maxViewGapMs: number;
  /** Longest single synchronous build slice (the card's own main-thread block). */
  maxSliceMs: number;
  /** Whether the live view's pump identity changed during the signing. */
  pumpSwitchedDuring: boolean;
  pdfBytes: number;
  queryBytes: number;
}

export interface StageRecord {
  id: number;
  name: string;
  startedAt: number;
  endedAt?: number;
  model: string;
  step: number;
  bladeCount: number;
  partNames: string[];
  waitedBytes: number;
  fromCache: boolean;
}

export interface Marks {
  bootAt: number;
  navStart?: number;
  firstFrameFromNav?: number;
  firstFrameAt?: number;
  panelAt?: number;
  firstRotateAt?: number;
  firstFullTurnAt?: number;
}

const listeners = new Set<() => void>();
let emitScheduled = false;

function emit() {
  if (emitScheduled) return;
  emitScheduled = true;
  queueMicrotask(() => {
    emitScheduled = false;
    for (const fn of listeners) fn();
  });
}

class Telemetry {
  bootAt = performance.now();
  requests: RequestRecord[] = [];
  stages: StageRecord[] = [];
  events: EventRecord[] = [];
  marks: Marks = { bootAt: performance.now() };
  /** Rolling window of adjacent live-frame gaps (~last 600 frames). */
  frameGaps: FrameGap[] = [];
  /** Rolling window of adjacent narrative view-update gaps. */
  viewUpdateGaps: FrameGap[] = [];
  cardMetrics: CardMetric[] = [];
  private nextEvent = 1;
  private nextRequest = 1;
  private nextStage = 1;
  private nextCard = 1;
  private lastFrameAt: number | undefined;
  private lastViewUpdateAt: number | undefined;
  private cardWindow: { until: number } | undefined;

  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  reset() {
    this.requests = [];
    this.stages = [];
    this.events = [];
    this.marks = { bootAt: this.bootAt };
    emit();
  }

  startRequest(key: string, url: string, purpose: RequestRecord["purpose"]): RequestRecord {
    const record: RequestRecord = {
      id: this.nextRequest++, key, url, bytes: 0, startedAt: performance.now(),
      status: "loading", purpose,
    };
    this.requests.push(record);
    emit();
    return record;
  }

  finishRequest(record: RequestRecord, bytes: number) {
    record.bytes = bytes;
    record.finishedAt = performance.now();
    record.status = "ok";
    emit();
    return record;
  }

  failRequest(record: RequestRecord) {
    record.finishedAt = performance.now();
    record.status = "error";
    emit();
  }

  receivedBytes(): number {
    return this.requests.reduce((sum, r) => (r.status === "ok" ? sum + r.bytes : sum), 0);
  }

  /** Bytes whose body finished before `until` (for first-lap accounting). */
  receivedBytesBefore(until: number | undefined): number {
    if (until === undefined) return this.receivedBytes();
    return this.requests.reduce(
      (sum, r) => (r.status === "ok" && (r.finishedAt ?? Infinity) <= until ? sum + r.bytes : sum), 0);
  }

  bytesForSuffix(suffix: string): number {
    return this.requests.reduce(
      (sum, r) => (r.status === "ok" && r.key.endsWith(suffix) ? sum + r.bytes : sum), 0);
  }

  loading(): RequestRecord[] {
    return this.requests.filter((r) => r.status === "loading");
  }

  /** Record the identity of a frame the visitor can actually see. */
  logEvent(kind: EventRecord["kind"], detail: string, bytes = 0, waitMs = 0) {
    this.events.push({ id: this.nextEvent++, at: performance.now(), kind, detail, bytes, waitMs });
    if (this.events.length > 200) this.events.shift();
    emit();
  }

  /** Called from the live render loop once per presented frame. */
  noteFrame(at = performance.now()) {
    if (this.lastFrameAt !== undefined) {
      const gap = at - this.lastFrameAt;
      const duringCard = this.cardWindow !== undefined && at <= this.cardWindow.until;
      this.frameGaps.push({ gap, at, duringCard });
      if (this.frameGaps.length > 600) this.frameGaps.shift();
    }
    this.lastFrameAt = at;
  }

  /**
   * Called whenever the narrative view state is emitted (controller.notify).
   * The "adjacent update interval" the requirement cares about is the spacing of
   * these view updates, which the card build must not stretch.
   */
  noteViewUpdate(at = performance.now()) {
    if (this.lastViewUpdateAt !== undefined) {
      const gap = at - this.lastViewUpdateAt;
      const duringCard = this.cardWindow !== undefined && at <= this.cardWindow.until;
      this.viewUpdateGaps.push({ gap, at, duringCard });
      if (this.viewUpdateGaps.length > 600) this.viewUpdateGaps.shift();
    }
    this.lastViewUpdateAt = at;
  }

  beginCardSign() {
    this.cardWindow = { until: Number.POSITIVE_INFINITY };
  }

  finishCardSign(detail: {
    serial: string; model: string; signAt: number; readyAt: number; pdfBytes: number; queryBytes: number;
    pumpSwitchedDuring: boolean; maxSliceMs: number;
  }): CardMetric {
    const since = this.frameGaps.filter((f) => f.at >= detail.signAt && f.at <= detail.readyAt);
    const maxGapMs = since.reduce((m, f) => Math.max(m, f.gap), 0);
    const viewSince = this.viewUpdateGaps.filter((f) => f.at >= detail.signAt && f.at <= detail.readyAt);
    const maxViewGapMs = viewSince.reduce((m, f) => Math.max(m, f.gap), 0);
    const metric: CardMetric = {
      id: this.nextCard++,
      serial: detail.serial,
      model: detail.model,
      signAt: detail.signAt,
      readyAt: detail.readyAt,
      readyMs: detail.readyAt - detail.signAt,
      maxGapMs,
      maxViewGapMs,
      maxSliceMs: detail.maxSliceMs,
      pumpSwitchedDuring: detail.pumpSwitchedDuring,
      pdfBytes: detail.pdfBytes,
      queryBytes: detail.queryBytes,
    };
    this.cardMetrics.push(metric);
    if (this.cardWindow) this.cardWindow = { until: detail.readyAt };
    emit();
    return metric;
  }

  recordStage(name: string, identity: { model: string; step: number; bladeCount: number; partNames: string[] },
    waitedBytes: number, fromCache: boolean, since?: number): StageRecord {
    const stage: StageRecord = {
      id: this.nextStage++, name, startedAt: since ?? performance.now(),
      endedAt: performance.now(),
      model: identity.model, step: identity.step, bladeCount: identity.bladeCount,
      partNames: identity.partNames, waitedBytes, fromCache,
    };
    this.stages.push(stage);
    if (identity.partNames.length) emit();
    return stage;
  }

  markFirstFrame() {
    if (this.marks.firstFrameAt === undefined) {
      // Navigation-relative: the kiosk's requirement is about the visitor's
      // wait from page open, not from React mount.
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      const t = performance.now();
      this.marks.firstFrameAt = t;
      this.marks.navStart = nav?.startTime ?? 0;
      this.marks.firstFrameFromNav = t;
      emit();
    }
  }

  markFirstRotate() {
    if (this.marks.firstRotateAt === undefined) {
      this.marks.firstRotateAt = performance.now();
      emit();
    }
  }

  markFirstFullTurn() {
    if (this.marks.firstFullTurnAt === undefined) {
      this.marks.firstFullTurnAt = performance.now();
      emit();
    }
  }

  snapshot() {
    return {
      bootAt: this.bootAt,
      receivedBytes: this.receivedBytes(),
      requests: this.requests.map((r) => ({ ...r })),
      stages: this.stages.map((s) => ({ ...s })),
      events: this.events.map((e) => ({ ...e })),
      marks: { ...this.marks },
      impellerBytes: this.bytesForSuffix(":detail"),
      firstLapBytes: this.receivedBytesBefore(this.marks.firstFullTurnAt),
      siblingHomeBytes: this.requests
        .filter((r) => r.purpose === "sibling" && r.status === "ok")
        .reduce((sum, r) => sum + r.bytes, 0),
      maxFrameGap: this.frameGaps.reduce((m, f) => Math.max(m, f.gap), 0),
      recentFrameGaps: this.frameGaps.slice(-240).map((f) => ({ gap: f.gap, at: f.at, duringCard: f.duringCard })),
      maxViewUpdateGap: this.viewUpdateGaps.reduce((m, f) => Math.max(m, f.gap), 0),
      viewUpdateGaps: this.viewUpdateGaps.slice(-300).map((f) => ({ gap: f.gap, at: f.at, duringCard: f.duringCard })),
      cardMetrics: this.cardMetrics.map((c) => ({ ...c })),
    };
  }
}

export const telemetry = new Telemetry();
