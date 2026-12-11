import{g as N,l as v}from"./store--3cp5qAW.js";const y=new URLSearchParams(location.search),f=y.get("card");function m(e){return document.querySelector(e)}const E=()=>m("#status"),L=()=>m("#sheet");function l(e,t="idle"){const n=E();n.textContent=e,n.dataset.kind=t}function T(e){return e<1e3?`${Math.round(e)} ms`:`${(e/1e3).toFixed(2)} s`}function M(e){return e==="whole"?"整机":e==="guard"?"拆开护罩":"叶轮特写"}function k(e){const t=L();t.replaceChildren();const n=e.meta.captions,i=document.createElement("header");i.className="card-head",i.innerHTML=`
    <div class="card-titles">
      <h1>水泵拆装图卡</h1>
      <p>${a(e.meta.pumpName)} · ${a(e.meta.code)} · ${a(e.meta.kind)} · ${a(e.meta.bladeName)} ${e.meta.bladeCount} 片</p>
    </div>
    <div class="card-meta"><span>签发 ${a(e.meta.issuedAt)}</span><span>编号 ${a(e.serial)}</span></div>`,t.append(i);const c=document.createElement("section");c.className="figures";const b=["whole","guard","impeller"];for(const o of b){const r=e.panels.find(s=>s.key===o),d=document.createElement("figure");d.dataset.panel=o;const C=o==="whole"?1:o==="guard"?2:3,$=document.createElement("figcaption");if($.innerHTML=`<b>${C}　${a(n[o])}</b><span>${a(H(e,o))}</span>`,r){const s=document.createElement("img");s.alt=`${e.meta.pumpName} · ${M(o)}`,s.width=r.width,s.height=r.height,s.loading="eager",s.src=g(r.bytes,"image/jpeg"),d.append(s,$)}else{const s=document.createElement("div");s.className="missing",s.textContent="此幅缺失",d.append(s,$)}c.append(d)}t.append(c);const u=document.createElement("footer");u.className="card-foot",u.innerHTML=`<span>同一外形，不同内部 · 横排三幅：整机 / 拆开护罩 / 叶轮特写 · 本卡按签发时的水泵与步骤绘制</span><span>${S(e)}</span>`,t.append(u);const h=g(e.pdf,"application/pdf"),p=document.createElement("div");p.className="actions",p.innerHTML=`
    <button type="button" id="print">打印这张图卡</button>
    <a id="download" href="${h}" download="拆装图卡-${a(e.serial)}.pdf">下载 PDF</a>
    <a id="pdf-open" href="${h}" target="_blank" rel="noopener">在新标签打开 PDF</a>`,m("#actions").replaceChildren(p),p.querySelector("#print").onclick=()=>window.print(),l(`已载入 ${e.serial} · 生成耗时 ${T(e.readyMs)}`,"ok")}function g(e,t){return URL.createObjectURL(new Blob([e.slice().buffer],{type:t}))}function H(e,t){const n=e.meta;return t==="whole"?`护罩握把 ${n.handle} · 护罩螺栓 ${n.bolts} · 铭牌 ${n.code}`:t==="guard"?`护罩已拆开 · 露出${n.bladeName}与轴`:`${n.bladeName} · ${n.bladeCount} 片 · 轮毂 · 轴`}function S(e){return`${e.model} 型 · ${e.meta.bladeName} ${e.meta.bladeCount} 片`}function a(e){return e.replace(/[&<>"']/g,t=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[t])}async function w(){const e=await v(),t=m("#archive-list");if(!e.length){t.innerHTML='<p class="muted" id="empty">还没有签发的图卡。</p>',l("图卡库为空","idle");return}const n=e.map((i,c)=>`
    <li>
      <a href="?card=${encodeURIComponent(i.id)}" data-card-id="${a(i.id)}">
        <span class="serial">${a(i.serial)}</span>
        <span>${a(i.meta.pumpName)}</span>
        <span>${a(i.meta.captions.impeller)}</span>
        <span class="mono">${a(i.meta.issuedAt)}</span>
        ${c===0?'<span class="first">最早签发</span>':""}
      </a>
    </li>`).join("");t.innerHTML=`<ul class="archive-rows" data-testid="archive-rows">${n}</ul>`,l(`共 ${e.length} 张图卡，最早为 ${e[0].serial}`,"ok")}async function U(){if(!f){await w();return}const e=await N(f);if(!e){l(`找不到图卡 ${f}`,"err"),await w();return}await k(e),window.__printCard=e}U().catch(e=>{l(`打印入口出错：${e instanceof Error?e.message:String(e)}`,"err")});
