// Helpers the kiosk uses to hand a signed card to the standalone print entry.
// The card lives in IndexedDB keyed by a sortable id; the print page reads it
// back by id, or lists the whole archive for reopening the earliest card.

import type { CardRecord } from "./store";
import { listCards } from "./store";

export interface ArchiveEntry {
  id: string;
  serial: string;
  issuedAt: string;
  model: "A" | "B";
  pumpName: string;
  code: string;
  readyMs: number;
}

export function toArchiveEntry(record: CardRecord): ArchiveEntry {
  return {
    id: record.id,
    serial: record.serial,
    issuedAt: record.issuedAt,
    model: record.model,
    pumpName: record.meta.pumpName,
    code: record.meta.code,
    readyMs: record.readyMs,
  };
}

export async function archiveEntries(): Promise<ArchiveEntry[]> {
  const cards = await listCards();
  return cards.map(toArchiveEntry);
}

/** Standalone print page URL for one signed card. */
export function printUrl(id: string): string {
  return `print.html?card=${encodeURIComponent(id)}`;
}
