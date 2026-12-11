// Durable card archive (IndexedDB). A card record is written once at signing
// and never mutated afterwards: its JPEGs, PDF, identity and captions are
// fixed, so rotating the model or switching pumps later cannot change it. The
// archive lets the earliest card be reopened even after many later signings.

import type { CardPdfMeta, PanelImage } from "./pdf";

export const DB_NAME = "pump-figure-cards";
export const DB_VERSION = 1;
export const STORE = "cards";

export interface CardRecord {
  /** Sortable id; also the print-entry query parameter. */
  id: string;
  issuedAt: string;
  serial: string;
  model: "A" | "B";
  meta: CardPdfMeta;
  panels: { key: PanelImage["key"]; bytes: Uint8Array; width: number; height: number }[];
  pdf: Uint8Array;
  /** ms between signing tap and the card being openable. */
  readyMs: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB 不可用"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("无法打开卡片库"));
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("卡片库操作失败"));
        t.oncomplete = () => db.close();
      }),
  );
}

export async function putCard(record: CardRecord): Promise<void> {
  await tx("readwrite", (store) => store.put(record));
}

export async function getCard(id: string): Promise<CardRecord | undefined> {
  const record = await tx<CardRecord | undefined>("readonly", (store) => store.get(id));
  return record ?? undefined;
}

export async function listCards(): Promise<CardRecord[]> {
  const all = await tx<CardRecord[]>("readonly", (store) => store.getAll());
  return (all ?? []).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The earliest-signed card still in the archive. */
export async function earliestCard(): Promise<CardRecord | undefined> {
  const cards = await listCards();
  return cards[0];
}
