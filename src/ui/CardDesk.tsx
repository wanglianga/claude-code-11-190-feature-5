import { useEffect, useState } from "react";
import type { Controller, ViewSnapshot } from "../core/controller";
import { CardService, type CardProgress, type CardResult } from "../cards/service";
import { archiveEntries, printUrl, type ArchiveEntry } from "../cards/archive";

interface Props {
  controller: Controller | undefined;
  view: ViewSnapshot;
  cardServiceRef: { current: CardService | undefined };
}

const PHASE_LABEL: Record<CardProgress["phase"], string> = {
  idle: "",
  preparing: "锁定身份…",
  rendering: "绘制三幅…",
  building: "写入图卡…",
  done: "已就绪",
  error: "生成失败",
};

export function CardDesk({ controller, view, cardServiceRef }: Props) {
  const [progress, setProgress] = useState<CardProgress>({ phase: "idle", message: "" });
  const [result, setResult] = useState<CardResult | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [archive, setArchive] = useState<ArchiveEntry[]>([]);
  const [lastReadyMs, setLastReadyMs] = useState<number | undefined>(undefined);
  const [controllerReady, setControllerReady] = useState(false);

  // Warm the worker/fonts so the first signing is fast, without touching the
  // live view.
  useEffect(() => {
    if (!controller) return;
    setControllerReady(true);
    if (!cardServiceRef.current) {
      const service = new CardService(controller);
      cardServiceRef.current = service;
      service.warm();
    }
  }, [controller, cardServiceRef]);

  const refreshArchive = async () => {
    try { setArchive(await archiveEntries()); } catch { /* ignore archive read errors */ }
  };
  useEffect(() => { void refreshArchive(); }, []);

  const sign = async () => {
    if (busy || !cardServiceRef.current) return;
    setBusy(true);
    setError(undefined);
    setProgress({ phase: "preparing", message: "锁定签发时的水泵与步骤…" });
    try {
      const res = await cardServiceRef.current.sign(view, {
        onProgress: (p) => setProgress(p),
      });
      setResult(res);
      setLastReadyMs(res.record.readyMs);
      // Reflect the new card in the archive list right away.
      await refreshArchive();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProgress({ phase: "error", message: "生成失败" });
    } finally {
      setBusy(false);
    }
  };

  const earliest = archive[0];
  const signedModel = result?.record.model;

  return (
    <section className="carddesk" aria-label="图卡签发" data-testid="carddesk">
      <header className="carddesk-head">
        <h2>可打印拆装图卡</h2>
        <span className="muted">按签发时的水泵与步骤，横排三幅：整机 · 拆开护罩 · 叶轮特写</span>
      </header>

      <div className="carddesk-row">
        <button
          type="button"
          className="sign-btn"
          data-testid="sign-card"
          onClick={() => void sign()}
          disabled={busy || !controllerReady}
        >
          {busy ? "签发中…" : "签发这张图卡"}
        </button>
        <span className="sign-status" data-testid="sign-status" data-phase={progress.phase}>
          {busy ? PHASE_LABEL[progress.phase] || progress.message : progress.phase === "done" ? `已签发 ${result?.record.serial ?? ""}` : "就绪"}
        </span>
        {lastReadyMs !== undefined && (
          <span className="mono muted" data-testid="sign-ready-ms">成品 {Math.round(lastReadyMs)} ms 可开</span>
        )}
      </div>

      {error && <p className="sign-error" role="alert" data-testid="sign-error">生成失败：{error}</p>}

      {result && (
        <div className="carddesk-result" data-testid="card-result" data-model={signedModel}>
          <div className="result-head">
            <b data-testid="card-serial">{result.record.serial}</b>
            <span className="muted">{result.record.meta.pumpName} · {result.record.meta.captions.impeller}</span>
          </div>
          <div className="result-thumbs">
            {result.record.panels.map((p) => (
              <figure key={p.key} className="mini">
                <img alt={p.key} src={panelUrl(p.bytes)} width={160} height={107} />
                <figcaption>{p.key === "whole" ? "整机" : p.key === "guard" ? "拆开护罩" : "叶轮特写"}</figcaption>
              </figure>
            ))}
          </div>
          <div className="result-actions">
            <a href={result.pdfUrl} target="_blank" rel="noopener" data-testid="open-pdf">打开 PDF</a>
            <a href={result.pdfUrl} download={`拆装图卡-${result.record.serial}.pdf`} data-testid="download-pdf">下载 PDF</a>
            <a href={printUrl(result.record.id)} target="_blank" rel="noopener" data-testid="open-print">独立打印入口</a>
          </div>
        </div>
      )}

      <div className="carddesk-archive">
        <div className="archive-head">
          <span>已签发 {archive.length} 张</span>
          {earliest && (
            <a href={printUrl(earliest.id)} target="_blank" rel="noopener" data-testid="reopen-earliest">
              重开最早签发 · {earliest.serial}
            </a>
          )}
        </div>
        {archive.length > 1 && (
          <ul className="archive-mini">
            {archive.slice(1, 6).reverse().map((entry) => (
              <li key={entry.id}>
                <a href={printUrl(entry.id)} target="_blank" rel="noopener">{entry.serial}</a>
                <span className="muted">{entry.pumpName}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

const panelUrlCache = new WeakMap<Uint8Array, string>();
function panelUrl(bytes: Uint8Array): string {
  const cached = panelUrlCache.get(bytes);
  if (cached) return cached;
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "image/jpeg" }));
  panelUrlCache.set(bytes, url);
  return url;
}
