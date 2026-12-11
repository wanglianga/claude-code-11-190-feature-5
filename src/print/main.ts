// Standalone print entry.
//
// A separate HTML page (print.html) that reads a signed card (or the whole
// archive) straight from IndexedDB. It never touches the kiosk's WebGL view, so
// the narrated model on the main page keeps rotating undisturbed while a card
// is opened and printed here. Opening the earliest card still works after many
// later signings because every card is a durable, immutable record.

import { getCard, listCards, type CardRecord } from "../cards/store";
import "./print.css";

const params = new URLSearchParams(location.search);
const cardId = params.get("card");

function $(sel: string) { return document.querySelector<HTMLElement>(sel)!; }
const statusEl = () => $("#status");
const sheet = () => $("#sheet");

function setStatus(text: string, kind: "ok" | "err" | "idle" = "idle") {
  const el = statusEl();
  el.textContent = text;
  el.dataset.kind = kind;
}

function fmt(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

function panelTitle(key: "whole" | "guard" | "impeller"): string {
  return key === "whole" ? "整机" : key === "guard" ? "拆开护罩" : "叶轮特写";
}

function renderCard(record: CardRecord) {
  const root = sheet();
  root.replaceChildren();
  const c = record.meta.captions;
  const header = document.createElement("header");
  header.className = "card-head";
  header.innerHTML = `
    <div class="card-titles">
      <h1>水泵拆装图卡</h1>
      <p>${escapeHtml(record.meta.pumpName)} · ${escapeHtml(record.meta.code)} · ${escapeHtml(record.meta.kind)} · ${escapeHtml(record.meta.bladeName)} ${record.meta.bladeCount} 片</p>
    </div>
    <div class="card-meta"><span>签发 ${escapeHtml(record.meta.issuedAt)}</span><span>编号 ${escapeHtml(record.serial)}</span></div>`;
  root.append(header);

  const strip = document.createElement("section");
  strip.className = "figures";
  const keys: ("whole" | "guard" | "impeller")[] = ["whole", "guard", "impeller"];
  for (const key of keys) {
    const panel = record.panels.find((p) => p.key === key);
    const fig = document.createElement("figure");
    fig.dataset.panel = key;
    const n = key === "whole" ? 1 : key === "guard" ? 2 : 3;
    const cap = document.createElement("figcaption");
    cap.innerHTML = `<b>${n}　${escapeHtml(c[key])}</b><span>${escapeHtml(subline(record, key))}</span>`;
    if (panel) {
      const img = document.createElement("img");
      img.alt = `${record.meta.pumpName} · ${panelTitle(key)}`;
      img.width = panel.width;
      img.height = panel.height;
      img.loading = "eager";
      img.src = bytesToUrl(panel.bytes, "image/jpeg");
      fig.append(img, cap);
    } else {
      const missing = document.createElement("div");
      missing.className = "missing";
      missing.textContent = "此幅缺失";
      fig.append(missing, cap);
    }
    strip.append(fig);
  }
  root.append(strip);

  const foot = document.createElement("footer");
  foot.className = "card-foot";
  foot.innerHTML = `<span>同一外形，不同内部 · 横排三幅：整机 / 拆开护罩 / 叶轮特写 · 本卡按签发时的水泵与步骤绘制</span><span>${panelTitleCount(record)}</span>`;
  root.append(foot);

  const pdf = bytesToUrl(record.pdf, "application/pdf");
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.innerHTML = `
    <button type="button" id="print">打印这张图卡</button>
    <a id="download" href="${pdf}" download="拆装图卡-${escapeHtml(record.serial)}.pdf">下载 PDF</a>
    <a id="pdf-open" href="${pdf}" target="_blank" rel="noopener">在新标签打开 PDF</a>`;
  $("#actions").replaceChildren(actions);
  actions.querySelector<HTMLButtonElement>("#print")!.onclick = () => window.print();
  setStatus(`已载入 ${record.serial} · 生成耗时 ${fmt(record.readyMs)}`, "ok");
}

function bytesToUrl(bytes: Uint8Array, type: string): string {
  return URL.createObjectURL(new Blob([bytes.slice().buffer], { type }));
}

function subline(record: CardRecord, key: "whole" | "guard" | "impeller"): string {
  const m = record.meta;
  return key === "whole" ? `护罩握把 ${m.handle} · 护罩螺栓 ${m.bolts} · 铭牌 ${m.code}`
    : key === "guard" ? `护罩已拆开 · 露出${m.bladeName}与轴`
      : `${m.bladeName} · ${m.bladeCount} 片 · 轮毂 · 轴`;
}

function panelTitleCount(record: CardRecord): string {
  return `${record.model} 型 · ${record.meta.bladeName} ${record.meta.bladeCount} 片`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
}

async function showArchive() {
  const cards = await listCards();
  const wrap = $("#archive-list");
  if (!cards.length) {
    wrap.innerHTML = `<p class="muted" id="empty">还没有签发的图卡。</p>`;
    setStatus("图卡库为空", "idle");
    return;
  }
  const rows = cards.map((card, i) => `
    <li>
      <a href="?card=${encodeURIComponent(card.id)}" data-card-id="${escapeHtml(card.id)}">
        <span class="serial">${escapeHtml(card.serial)}</span>
        <span>${escapeHtml(card.meta.pumpName)}</span>
        <span>${escapeHtml(card.meta.captions.impeller)}</span>
        <span class="mono">${escapeHtml(card.meta.issuedAt)}</span>
        ${i === 0 ? `<span class="first">最早签发</span>` : ""}
      </a>
    </li>`).join("");
  wrap.innerHTML = `<ul class="archive-rows" data-testid="archive-rows">${rows}</ul>`;
  setStatus(`共 ${cards.length} 张图卡，最早为 ${cards[0].serial}`, "ok");
}

async function boot() {
  if (!cardId) {
    await showArchive();
    return;
  }
  const record = await getCard(cardId);
  if (!record) {
    setStatus(`找不到图卡 ${cardId}`, "err");
    await showArchive();
    return;
  }
  await renderCard(record);
  // Expose for the automated harness (read-only).
  (window as unknown as { __printCard?: CardRecord }).__printCard = record;
}

boot().catch((error) => {
  setStatus(`打印入口出错：${error instanceof Error ? error.message : String(error)}`, "err");
});
