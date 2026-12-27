/* MyAtmos OS — Konwertowanie 5.1.2 (8-Channel Activity Charts) + Live 3D Calibration Room */

(function () {
  const CH_META = [
    { key: "FL",   label: "FL (Przód L)",   color: "#60cdff", group: "bed" },
    { key: "FR",   label: "FR (Przód P)",   color: "#38a3f1", group: "bed" },
    { key: "C",    label: "C (Dialogi)",    color: "#6ccb5f", group: "bed" },
    { key: "LFE",  label: "LFE (Sub)",      color: "#ffb900", group: "bed" },
    { key: "SL",   label: "SL (Tył L)",     color: "#f78166", group: "bed" },
    { key: "SR",   label: "SR (Tył P)",     color: "#ff99a4", group: "bed" },
    { key: "TopL", label: "TopL (Góra L)",  color: "#d99ef0", group: "top" },
    { key: "TopR", label: "TopR (Góra P)",  color: "#c586c0", group: "top" },
  ];

  let lastAnalysis = null;
  let activeFilter = "all"; // "all" | "bed" | "top"
  let converterBound = false;

  const $ = (id) => document.getElementById(id);

  function fmtSec(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function esc(str) {
    return typeof escapeHtml === "function"
      ? escapeHtml(str)
      : String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function drawSingleChannelCanvas(canvas, series, times, color) {
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    const padL = 34, padR = 10, padT = 10, padB = 20;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#141414";
    ctx.fillRect(0, 0, W, H);

    // Grid lines (0%, 50%, 100%)
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    ctx.font = "10px 'Cascadia Mono', Consolas, monospace";
    ctx.fillStyle = "#7a7a7a";
    for (let i = 0; i <= 2; i++) {
      const y = padT + (plotH * i) / 2;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.fillText(`${100 - i * 50}%`, 3, y + 3);
    }

    if (!series || series.length < 2) return;

    // X-axis start / mid / end time labels
    const nPts = series.length;
    const tLast = times && times.length ? times[times.length - 1] : 0;
    ctx.fillStyle = "#7a7a7a";
    ctx.fillText("0:00", padL, H - 5);
    ctx.fillText(fmtSec(tLast * 0.5), padL + plotW * 0.5 - 12, H - 5);
    ctx.fillText(fmtSec(tLast), W - padR - 28, H - 5);

    // Filled area under curve
    ctx.beginPath();
    ctx.moveTo(padL, padT + plotH);
    for (let i = 0; i < nPts; i++) {
      const x = padL + (i / (nPts - 1)) * plotW;
      const v = Math.max(0, Math.min(1, Number(series[i] || 0)));
      const y = padT + plotH * (1 - v);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.closePath();
    ctx.fillStyle = color + "33";
    ctx.fill();

    // Crisp waveform line
    ctx.beginPath();
    for (let i = 0; i < nPts; i++) {
      const x = padL + (i / (nPts - 1)) * plotW;
      const v = Math.max(0, Math.min(1, Number(series[i] || 0)));
      const y = padT + plotH * (1 - v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.9;
    ctx.stroke();
  }

  function draw8ChChart(data) {
    const grid = $("cvPerChannelGrid");
    if (!grid || !data || !data.channels) return;
    const shown = CH_META.filter((c) => activeFilter === "all" || c.group === activeFilter);
    const times = data.times || [];

    grid.innerHTML = shown.map((c) => {
      const m = (data.metrics && data.metrics[c.key]) || { activePct: 0, avgLevel: 0, peakLevel: 0 };
      return `
        <div class="cv-channel-card ${c.group === "top" ? "is-top" : ""}">
          <div class="cv-channel-head">
            <span class="cv-channel-title"><span class="cv-legend-dot" style="background:${c.color};"></span>${esc(c.label)}</span>
            <span class="cv-channel-stats">Aktywność: <strong>${m.activePct}%</strong> • Szczyt: ${Math.round(m.peakLevel * 100)}%</span>
          </div>
          <canvas id="cvChCanvas_${esc(c.key)}" width="460" height="112"></canvas>
        </div>
      `;
    }).join("");

    shown.forEach((c) => {
      const cv = $(`cvChCanvas_${c.key}`);
      if (cv) drawSingleChannelCanvas(cv, data.channels[c.key] || [], times, c.color);
    });
  }

  function drawBedVsHeightChart(data) {
    const canvas = $("cvHeightCanvas");
    if (!canvas || !data || !data.channels) return;
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    const padL = 44, padR = 14, padT = 14, padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#141414";
    ctx.fillRect(0, 0, W, H);

    const ch = data.channels;
    const nPts = (data.times || []).length;
    if (nPts < 2) return;

    const bedArr = [];
    const topArr = [];
    for (let i = 0; i < nPts; i++) {
      const bed = Math.max(
        ch.FL?.[i] || 0, ch.FR?.[i] || 0, ch.C?.[i] || 0,
        ch.LFE?.[i] || 0, ch.SL?.[i] || 0, ch.SR?.[i] || 0
      );
      const top = Math.max(ch.TopL?.[i] || 0, ch.TopR?.[i] || 0);
      bedArr.push(bed);
      topArr.push(top);
    }

    // Grid
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    ctx.font = "10.5px 'Cascadia Mono', Consolas, monospace";
    ctx.fillStyle = "#8a8a8a";
    for (let i = 0; i <= 2; i++) {
      const y = padT + (plotH * i) / 2;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.fillText(`${100 - i * 50}%`, 6, y + 4);
    }

    // Filled area for 5.1 bed
    ctx.beginPath();
    ctx.moveTo(padL, padT + plotH);
    for (let i = 0; i < nPts; i++) {
      const x = padL + (i / (nPts - 1)) * plotW;
      const y = padT + plotH * (1 - Math.min(1, bedArr[i]));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.closePath();
    ctx.fillStyle = "rgba(96, 205, 255, 0.16)";
    ctx.fill();

    // Line for 5.1 bed
    ctx.beginPath();
    for (let i = 0; i < nPts; i++) {
      const x = padL + (i / (nPts - 1)) * plotW;
      const y = padT + plotH * (1 - Math.min(1, bedArr[i]));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#60cdff";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Filled area for TopL/TopR height
    ctx.beginPath();
    ctx.moveTo(padL, padT + plotH);
    for (let i = 0; i < nPts; i++) {
      const x = padL + (i / (nPts - 1)) * plotW;
      const y = padT + plotH * (1 - Math.min(1, topArr[i]));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.closePath();
    ctx.fillStyle = "rgba(217, 158, 240, 0.28)";
    ctx.fill();

    // Line for TopL/TopR
    ctx.beginPath();
    for (let i = 0; i < nPts; i++) {
      const x = padL + (i / (nPts - 1)) * plotW;
      const y = padT + plotH * (1 - Math.min(1, topArr[i]));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#e9c2e6";
    ctx.lineWidth = 2.1;
    ctx.stroke();

    // Labels
    ctx.fillStyle = "#60cdff";
    ctx.fillText("5.1 (FL/FR/C/LFE/SL/SR)", padL + 6, H - 6);
    ctx.fillStyle = "#e9c2e6";
    ctx.fillText("Góra Atmos (TopL / TopR)", padL + 190, H - 6);
  }

  function renderMetrics(data) {
    const grid = $("cvMetricsGrid");
    const badge = $("cvSummaryBadge");
    const ratio = $("cvTopRatioBadge");
    const meta = $("cvChartMeta");
    if (!data || !data.metrics) return;

    if (badge) {
      badge.textContent = `${data.title || data.filename} (${fmtSec(data.duration)})`;
    }
    if (ratio && data.summary) {
      ratio.textContent = `5.1: ${data.summary.bedActivePct}% • Góra Atmos: ${data.summary.heightActivePct}%`;
    }
    if (meta) {
      meta.textContent = `Dekoder: ${data.decoder || "5.1.2"} • Czas: ${fmtSec(data.duration)}`;
    }
    if (grid) {
      grid.innerHTML = CH_META.map((c) => {
        const m = data.metrics[c.key] || { activePct: 0, avgLevel: 0, peakLevel: 0 };
        return `
          <div class="cv-metric-card ${c.group === "top" ? "is-top" : ""}">
            <div class="cv-ch-name">
              <span>${esc(c.label)}</span>
              <span class="cv-legend-dot" style="background:${c.color};"></span>
            </div>
            <div class="cv-ch-val">${m.activePct}%</div>
            <div class="cv-ch-sub">Śr. ${Math.round(m.avgLevel * 100)}% • Szczyt ${Math.round(m.peakLevel * 100)}%</div>
          </div>
        `;
      }).join("");
    }
  }

  function applyAnalysis(data) {
    if (!data || !data.channels) return;
    lastAnalysis = data;
    draw8ChChart(data);
    drawBedVsHeightChart(data);
    renderMetrics(data);
  }

  async function analyzeFilename(filename) {
    if (!filename) return;
    const badge = $("cvSummaryBadge");
    if (badge) badge.textContent = `Analizowanie 8 kanałów: ${filename}...`;
    try {
      const res = await fetch(`/api/convert/analyze?filename=${encodeURIComponent(filename)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (badge) badge.textContent = data.error || "Błąd analizy 8 kanałów.";
        return;
      }
      applyAnalysis(data);
    } catch (err) {
      if (badge) badge.textContent = `Błąd analizy: ${err.message}`;
    }
  }

  async function populateLibrarySelect() {
    const sel = $("cvLibrarySelect");
    const expSel = $("cvExportFileSelect");
    if (!sel && !expSel) return;
    try {
      const res = await fetch("/api/library");
      if (!res.ok) return;
      const items = await res.json();
      [sel, expSel].forEach((el) => {
        if (!el) return;
        const prev = el.value;
        el.innerHTML = "";
        items.forEach((it) => {
          const opt = document.createElement("option");
          opt.value = it.filename;
          opt.textContent = `${it.title || it.filename} (${it.sizeMB} MB)`;
          el.appendChild(opt);
        });
        if (prev && items.some((x) => x.filename === prev)) {
          el.value = prev;
        } else if (items.length > 0) {
          el.value = items[0].filename;
        }
      });
      if (!lastAnalysis && sel && sel.value) {
        await analyzeFilename(sel.value);
      }
    } catch (_) {}
  }

  function bindConverterUi() {
    if (converterBound) return;
    converterBound = true;

    document.querySelectorAll(".cv-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeFilter = btn.dataset.cvFilter || "all";
        document.querySelectorAll(".cv-filter-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        if (lastAnalysis) draw8ChChart(lastAnalysis);
      });
    });

    $("cvAnalyzeBtn")?.addEventListener("click", () => {
      const fn = $("cvLibrarySelect")?.value;
      if (fn) analyzeFilename(fn);
    });

    $("cvCompressBtn")?.addEventListener("click", async () => {
      const fn = $("cvLibrarySelect")?.value;
      const mode = $("pcVideoModeSelect")?.value || "h264_compact";
      if (!fn) return;
      const res = await fetch("/api/library/compress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: fn, videoMode: mode === "copy" ? "h264_compact" : mode }),
      });
      const data = await res.json();
      if (!data.ok && $("convertBanner")) {
        $("convertBanner").textContent = data.error || "Nie można uruchomić kompresji.";
      } else if (typeof pollConvertStatus === "function") {
        pollConvertStatus();
      }
    });

    $("cvExportBtn")?.addEventListener("click", async () => {
      const fn = $("cvExportFileSelect")?.value;
      const layout = $("cvExportLayoutSelect")?.value || "5.1";
      const st = $("cvExportStatus");
      if (!fn) {
        if (st) st.textContent = "Najpierw wybierz plik .myatmos z listy.";
        return;
      }
      if (st) st.textContent = `Uruchamianie konwersji ${fn} → ${layout === "stereo" ? "Stereo 2.0" : "5.1"}...`;
      try {
        const res = await fetch("/api/library/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: fn, layout }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (st) st.textContent = data.error || "Nie można uruchomić eksportu.";
          return;
        }
        if (typeof pollConvertStatus === "function") {
          pollConvertStatus();
        }
        // Poll export status locally until finished
        const pollExp = async () => {
          try {
            const r = await fetch("/api/convert-status");
            const s = await r.json();
            if (s.busy) {
              if (st) st.textContent = s.stage || "Konwertowanie...";
              setTimeout(pollExp, 1200);
            } else if (s.error) {
              if (st) st.textContent = `Błąd: ${s.error}`;
            } else if (s.stage) {
              if (st) st.textContent = s.stage;
            }
          } catch (_) {}
        };
        setTimeout(pollExp, 900);
      } catch (err) {
        if (st) st.textContent = `Błąd: ${err.message}`;
      }
    });

    $("cvOpenExportBtn")?.addEventListener("click", async () => {
      try {
        await fetch("/api/open-export-folder", { method: "POST" });
      } catch (_) {}
    });
  }

  async function initConverterTab() {
    bindConverterUi();
    await populateLibrarySelect();
    try {
      const r = await fetch("/api/info");
      if (r.ok) {
        const info = await r.json();
        const pill = $("cvDecoderPill");
        if (pill) {
          pill.textContent = info.cavernReady ? `Cavern 5.1.2 (${info.cavernTool})` : "FFmpeg 5.1.2";
        }
      }
    } catch (_) {}
  }

  window.initConverterTab = initConverterTab;
  window.applyConverter8ChAnalysis = applyAnalysis;
  window.analyzeMyAtmos8Ch = analyzeFilename;

  // ====================================================================
  // LIVE 3D SOUND MONITOR (Mixer-3D Architectural Perspective + Slow-Mo/Loop)
  // ====================================================================
  let monLoopStarted = false;
  let monLoopEnabled = false;
  const bedTrail = [];
  const topTrail = [];
  let smoothBed = { x: 0, z: -0.2, y: 0.45 };
  let smoothTop = { x: 0, z: 0.0, y: 0.88 };

  const SPK_LAYOUT = [
    { key: "FL",   label: "FL",   nx: -0.78, nz: -0.78, ny: 0.44, color: "#60cdff" },
    { key: "C",    label: "C",    nx:  0.00, nz: -0.84, ny: 0.44, color: "#6ccb5f" },
    { key: "FR",   label: "FR",   nx:  0.78, nz: -0.78, ny: 0.44, color: "#38a3f1" },
    { key: "LFE",  label: "LFE",  nx: -0.45, nz: -0.82, ny: 0.14, color: "#ffb900" },
    { key: "SL",   label: "SL",   nx: -0.82, nz:  0.65, ny: 0.46, color: "#f78166" },
    { key: "SR",   label: "SR",   nx:  0.82, nz:  0.65, ny: 0.46, color: "#ff99a4" },
    { key: "TopL", label: "TopL", nx: -0.52, nz: -0.08, ny: 0.90, color: "#d99ef0" },
    { key: "TopR", label: "TopR", nx:  0.52, nz: -0.08, ny: 0.90, color: "#c586c0" },
  ];

  function drawMixerStylePerspectiveBox(ctx, W, H, pad, topLbl, bottomLbl) {
    const rw = W - pad * 2;
    const rh = H - pad * 2;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#191919";
    ctx.fillRect(pad, pad, rw, rh);

    // Architectural inner perspective box (matching Mixer 3D)
    const inset = 24;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.07)";
    ctx.lineWidth = 1;
    ctx.strokeRect(pad + inset, pad + inset, rw - inset * 2, rh - inset * 2);
    ctx.beginPath();
    ctx.moveTo(pad, pad); ctx.lineTo(pad + inset, pad + inset);
    ctx.moveTo(pad + rw, pad); ctx.lineTo(pad + rw - inset, pad + inset);
    ctx.moveTo(pad, pad + rh); ctx.lineTo(pad + inset, pad + rh - inset);
    ctx.moveTo(pad + rw, pad + rh); ctx.lineTo(pad + rw - inset, pad + rh - inset);
    ctx.stroke();

    // 6x6 subtle grid
    ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
    for (let i = 1; i < 6; i++) {
      const gx = pad + (rw * i) / 6;
      const gy = pad + (rh * i) / 6;
      ctx.beginPath(); ctx.moveTo(gx, pad); ctx.lineTo(gx, pad + rh); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(pad + rw, gy); ctx.stroke();
    }

    ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
    ctx.strokeRect(pad, pad, rw, rh);

    ctx.font = "10.5px 'Segoe UI', sans-serif";
    ctx.fillStyle = "#9a9a9a";
    ctx.fillText(topLbl, pad + 6, pad - 8);
    ctx.fillText(bottomLbl, pad + 6, H - 8);
  }

  function initMonVuGrid() {
    const grid = $("monVuGrid");
    if (!grid || grid.children.length > 0) return;
    grid.innerHTML = CH_META.map((c) => `
      <div class="mon-vu-item ${c.group === "top" ? "is-top" : ""}">
        <div class="mon-vu-track">
          <div class="mon-vu-fill" id="monVu_${esc(c.key)}" style="background:${c.color};"></div>
        </div>
        <span class="mon-vu-lbl">${esc(c.key)}</span>
      </div>
    `).join("");
  }

  let monAdmLoadedFn = "";
  let monAdmObjects = null;

  function sampleAdmObjectsAt(data, tSec) {
    if (!data || !Array.isArray(data.objects)) return [];
    const out = [];
    for (const obj of data.objects) {
      const fr = obj.frames;
      if (!fr || !fr.length) continue;
      // Binary search for latest frame <= tSec
      let lo = 0, hi = fr.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (fr[mid][0] <= tSec) lo = mid;
        else hi = mid - 1;
      }
      const a = fr[lo];
      const b = lo + 1 < fr.length ? fr[lo + 1] : a;
      const dt = b[0] - a[0];
      const alpha = dt > 0.001 && tSec >= a[0] && tSec <= b[0] ? (tSec - a[0]) / dt : 0;
      out.push({
        id: obj.id,
        name: obj.name,
        color: obj.color || "#ff9f43",
        nx: a[1] + (b[1] - a[1]) * alpha,
        nz: a[2] + (b[2] - a[2]) * alpha,
        ny: a[3] + (b[3] - a[3]) * alpha,
      });
    }
    return out;
  }

  let monRafId = null;

  function stopMonitorLiveRoom() {
    if (monRafId !== null) {
      cancelAnimationFrame(monRafId);
      monRafId = null;
    }
    monLoopStarted = false;
  }

  function drawMonitorRoomFrame() {
    const page = $("v2PageMonitor");
    if (!page || !page.classList.contains("active-page")) {
      stopMonitorLiveRoom();
      return;
    }
    monRafId = requestAnimationFrame(drawMonitorRoomFrame);

    const topCanvas = $("monTopCanvas");
    const frontCanvas = $("monFrontCanvas");
    if (!topCanvas || !frontCanvas) return;

    const tel = typeof window.getAtmosLiveTelemetry === "function"
      ? window.getAtmosLiveTelemetry()
      : { loaded: false, playing: false, title: "", levels: {} };
    const lv = tel.levels || {};

    // Auto-fetch real 3D ADM objects timeline for the currently loaded movie (when converted with EBU ADM 3D)
    const curFn = window._antsonicCurrentMovie || "";
    if (curFn && curFn !== monAdmLoadedFn) {
      monAdmLoadedFn = curFn;
      monAdmObjects = null;
      fetch(`/media/${encodeURIComponent(curFn)}/objects_3d.json`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (monAdmLoadedFn === curFn && d && Array.isArray(d.objects) && d.objects.length) {
            monAdmObjects = d;
          }
        })
        .catch(() => {});
    } else if (!curFn && monAdmLoadedFn) {
      monAdmLoadedFn = "";
      monAdmObjects = null;
    }

    const vidEl = $("videoEl");
    const curTime = vidEl ? Number(vidEl.currentTime || 0) : 0;
    const activeAdmPts = monAdmObjects ? sampleAdmObjectsAt(monAdmObjects, curTime) : [];

    // Update 8 live VU bars
    CH_META.forEach((c) => {
      const bar = $(`monVu_${c.key}`);
      if (bar) {
        const pct = Math.min(100, Math.round((lv[c.key] || 0) * 260));
        bar.style.height = `${pct}%`;
      }
    });

    const fl = lv.FL || 0, fr = lv.FR || 0, c = lv.C || 0, lfe = lv.LFE || 0;
    const sl = lv.SL || 0, sr = lv.SR || 0, tl = lv.TopL || 0, tr = lv.TopR || 0;
    const bedSum = fl + fr + c + sl + sr + 0.001;
    const topSum = tl + tr + 0.001;

    const targetBedX = ((fr + sr) - (fl + sl)) / bedSum * 0.82;
    const targetBedZ = ((sl + sr) - (fl + fr + c)) / bedSum * 0.82;
    const targetBedY = 0.44 + (topSum > 0.06 ? Math.min(0.25, topSum * 0.35) : 0);

    const targetTopX = (tr - tl) / topSum * 0.65;
    const targetTopZ = ((sl + sr) - (fl + fr)) / (bedSum + 0.2) * 0.35;
    const targetTopY = 0.78 + Math.min(0.16, topSum * 0.28);

    smoothBed.x += (targetBedX - smoothBed.x) * 0.22;
    smoothBed.z += (targetBedZ - smoothBed.z) * 0.22;
    smoothBed.y += (targetBedY - smoothBed.y) * 0.22;

    smoothTop.x += (targetTopX - smoothTop.x) * 0.25;
    smoothTop.z += (targetTopZ - smoothTop.z) * 0.25;
    smoothTop.y += (targetTopY - smoothTop.y) * 0.25;

    const hasSignal = bedSum > 0.025 || topSum > 0.025 || lfe > 0.03;
    if (hasSignal) {
      bedTrail.push({ x: smoothBed.x, z: smoothBed.z, y: smoothBed.y });
      if (bedTrail.length > 28) bedTrail.shift();
      if (topSum > 0.025) {
        topTrail.push({ x: smoothTop.x, z: smoothTop.z, y: smoothTop.y });
        if (topTrail.length > 28) topTrail.shift();
      }
    }

    const badge = $("monLiveBadge");
    if (badge) {
      if (activeAdmPts.length > 0 && tel.loaded) {
        badge.textContent = `Prawdziwe obiekty 3D (ADM: ${activeAdmPts.length}) • ${tel.title || "Atmos"}`;
      } else if (tel.loaded && tel.playing) {
        badge.textContent = `Na żywo: ${tel.title || "Film 5.1.2"}`;
      } else if (hasSignal) {
        badge.textContent = "Aktywny sygnał 5.1.2";
      } else {
        badge.textContent = tel.loaded ? `Wstrzymano: ${tel.title || "Film"}` : "Oczekiwanie na dźwięk";
      }
    }

    const pad = 28;
    // ---- 1. TOP VIEW (X / Z) ----
    {
      const ctx = topCanvas.getContext("2d");
      const W = topCanvas.width, H = topCanvas.height;
      const rx = (nx) => pad + ((nx + 1) / 2) * (W - 2 * pad);
      const rz = (nz) => pad + ((nz + 1) / 2) * (H - 2 * pad);

      drawMixerStylePerspectiveBox(ctx, W, H, pad, "EKRAN / PRZÓD", "TYŁ POKOJU");
      ctx.fillStyle = "rgba(96, 205, 255, 0.45)";
      ctx.fillRect(W * 0.3, pad - 2, W * 0.4, 4);

      const lx = rx(0), lz = rz(0.05);
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.strokeStyle = "#60cdff";
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(lx, lz, 14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#e6e6e6";
      ctx.font = "10px 'Segoe UI', sans-serif";
      ctx.fillText("TY", lx - 6, lz + 3);

      SPK_LAYOUT.forEach((s) => {
        const val = Math.min(1, (lv[s.key] || 0) * 2.2);
        const px = rx(s.nx), pz = rz(s.nz);
        if (val > 0.04) {
          ctx.beginPath();
          ctx.arc(px, pz, 11 + val * 20, 0, Math.PI * 2);
          ctx.fillStyle = s.color + "33";
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(px, pz, 6 + val * 3.5, 0, Math.PI * 2);
        ctx.fillStyle = s.color;
        ctx.fill();
        ctx.fillStyle = "#e6e6e6";
        ctx.font = "10px 'Cascadia Mono', Consolas, monospace";
        ctx.fillText(s.label, px - 10, pz + 18);
      });

      if (activeAdmPts.length > 0) {
        activeAdmPts.forEach((o, idx) => {
          const ox = rx(o.nx), oz = rz(o.nz);
          const rad = 6.5 + o.ny * 4.5;
          ctx.beginPath();
          ctx.arc(ox, oz, rad + 4, 0, Math.PI * 2);
          ctx.fillStyle = o.color + "33";
          ctx.fill();
          ctx.beginPath();
          ctx.arc(ox, oz, rad, 0, Math.PI * 2);
          ctx.fillStyle = o.color;
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.fillStyle = "#07131a";
          ctx.font = "700 8.5px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(`O${idx + 1}`, ox, oz + 3);
        });
        ctx.textAlign = "left";
      } else {
        if (bedTrail.length > 1) {
          ctx.beginPath();
          bedTrail.forEach((pt, i) => (i === 0 ? ctx.moveTo(rx(pt.x), rz(pt.z)) : ctx.lineTo(rx(pt.x), rz(pt.z))));
          ctx.strokeStyle = "rgba(96, 205, 255, 0.55)";
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        if (topTrail.length > 1) {
          ctx.beginPath();
          topTrail.forEach((pt, i) => (i === 0 ? ctx.moveTo(rx(pt.x), rz(pt.z)) : ctx.lineTo(rx(pt.x), rz(pt.z))));
          ctx.strokeStyle = "rgba(217, 158, 240, 0.72)";
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        if (bedSum > 0.025) {
          ctx.beginPath();
          ctx.arc(rx(smoothBed.x), rz(smoothBed.z), 8 + Math.min(9, bedSum * 6), 0, Math.PI * 2);
          ctx.fillStyle = "#60cdff";
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        if (topSum > 0.025) {
          ctx.beginPath();
          ctx.arc(rx(smoothTop.x), rz(smoothTop.z), 7 + Math.min(10, topSum * 10), 0, Math.PI * 2);
          ctx.fillStyle = "#e9c2e6";
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
    }

    // ---- 2. FRONT VIEW (X / Y — Floor vs Ceiling Atmos) ----
    {
      const ctx = frontCanvas.getContext("2d");
      const W = frontCanvas.width, H = frontCanvas.height;
      const rx = (nx) => pad + ((nx + 1) / 2) * (W - 2 * pad);
      const ry = (ny) => (H - pad) - ny * (H - 2 * pad);

      drawMixerStylePerspectiveBox(ctx, W, H, pad, "SUFIT (KANAŁY GÓRNE ATMOS)", "PODŁOGA / LFE");

      const lx = rx(0), ly = ry(0.42);
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.strokeStyle = "#60cdff";
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(lx, ly, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      SPK_LAYOUT.forEach((s) => {
        const val = Math.min(1, (lv[s.key] || 0) * 2.2);
        const px = rx(s.nx), py = ry(s.ny);
        if (val > 0.04) {
          ctx.beginPath();
          ctx.arc(px, py, 10 + val * 18, 0, Math.PI * 2);
          ctx.fillStyle = s.color + "33";
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(px, py, 6 + val * 3, 0, Math.PI * 2);
        ctx.fillStyle = s.color;
        ctx.fill();
        ctx.fillStyle = "#e6e6e6";
        ctx.font = "10px 'Cascadia Mono', Consolas, monospace";
        ctx.fillText(s.label, px - 10, py + 16);
      });

      if (activeAdmPts.length > 0) {
        activeAdmPts.forEach((o, idx) => {
          const ox = rx(o.nx), oy = ry(0.12 + o.ny * 0.82);
          const rad = 6.5 + o.ny * 4.0;
          ctx.beginPath();
          ctx.arc(ox, oy, rad + 4, 0, Math.PI * 2);
          ctx.fillStyle = o.color + "33";
          ctx.fill();
          ctx.beginPath();
          ctx.arc(ox, oy, rad, 0, Math.PI * 2);
          ctx.fillStyle = o.color;
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.fillStyle = "#07131a";
          ctx.font = "700 8.5px 'Segoe UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(`O${idx + 1}`, ox, oy + 3);
        });
        ctx.textAlign = "left";
      } else {
        if (bedTrail.length > 1) {
          ctx.beginPath();
          bedTrail.forEach((pt, i) => (i === 0 ? ctx.moveTo(rx(pt.x), ry(pt.y)) : ctx.lineTo(rx(pt.x), ry(pt.y))));
          ctx.strokeStyle = "rgba(96, 205, 255, 0.55)";
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        if (topTrail.length > 1) {
          ctx.beginPath();
          topTrail.forEach((pt, i) => (i === 0 ? ctx.moveTo(rx(pt.x), ry(pt.y)) : ctx.lineTo(rx(pt.x), ry(pt.y))));
          ctx.strokeStyle = "rgba(217, 158, 240, 0.75)";
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        if (bedSum > 0.025) {
          ctx.beginPath();
          ctx.arc(rx(smoothBed.x), ry(smoothBed.y), 8 + Math.min(9, bedSum * 6), 0, Math.PI * 2);
          ctx.fillStyle = "#60cdff";
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        if (topSum > 0.025) {
          ctx.beginPath();
          ctx.arc(rx(smoothTop.x), ry(smoothTop.y), 7 + Math.min(10, topSum * 10), 0, Math.PI * 2);
          ctx.fillStyle = "#e9c2e6";
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
    }
  }

  function ensureMonitorLiveRoom() {
    initMonVuGrid();
    const playBtn = $("monPlayBtn");
    if (playBtn && !playBtn.dataset.bound) {
      playBtn.dataset.bound = "1";
      playBtn.addEventListener("click", () => {
        const mainPlay = $("playBtn");
        if (mainPlay && !mainPlay.disabled) mainPlay.click();
      });
    }
    const speedSel = $("monSpeedSelect");
    if (speedSel && !speedSel.dataset.bound) {
      speedSel.dataset.bound = "1";
      speedSel.addEventListener("change", () => {
        if (typeof window.setAtmosPlaybackRate === "function") {
          window.setAtmosPlaybackRate(parseFloat(speedSel.value || "1"));
        }
      });
    }
    const loopBtn = $("monLoopBtn");
    if (loopBtn && !loopBtn.dataset.bound) {
      loopBtn.dataset.bound = "1";
      loopBtn.addEventListener("click", () => {
        monLoopEnabled = !monLoopEnabled;
        loopBtn.textContent = monLoopEnabled ? "Pętla: WŁ" : "Pętla: WYŁ";
        loopBtn.classList.toggle("active", monLoopEnabled);
        if (typeof window.setAtmosLoop === "function") window.setAtmosLoop(monLoopEnabled);
      });
    }
    const soloBtn = $("monSoloTopBtn");
    if (soloBtn && !soloBtn.dataset.bound) {
      soloBtn.dataset.bound = "1";
      soloBtn.addEventListener("click", () => {
        const mainSolo = $("soloHeightBtn");
        if (mainSolo) {
          mainSolo.click();
          soloBtn.classList.toggle("height-active", mainSolo.classList.contains("height-active"));
        }
      });
    }
    if (!monLoopStarted) {
      monLoopStarted = true;
      monRafId = requestAnimationFrame(drawMonitorRoomFrame);
    }
  }

  window.ensureMonitorLiveRoom = ensureMonitorLiveRoom;
  window.stopMonitorLiveRoom = stopMonitorLiveRoom;
  window.ensureCalLiveRoom = ensureMonitorLiveRoom;
})();
