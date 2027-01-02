/* MyAtmos OS — Native Embedded AutoDub Studio 5.1.2 Controller (Fluent 2 UI, Zero Iframe) */

(function () {
  "use strict";

  const API_BASE = "/api/autodub/proxy";
  const els = {
    statusPill: document.getElementById("autodubStatusPill"),
    gpuPill: document.getElementById("adGpuPill"),
    cavernPill: document.getElementById("adCavernPill"),
    pickMovieBtn: document.getElementById("adPickMovieBtn"),
    pickDubBtn: document.getElementById("adPickDubBtn"),
    moviePath: document.getElementById("adMoviePath"),
    dubPath: document.getElementById("adDubPath"),
    movieMeta: document.getElementById("adMovieMeta"),
    dubMeta: document.getElementById("adDubMeta"),
    movieDrop: document.getElementById("adMovieDrop"),
    dubDrop: document.getElementById("adDubDrop"),
    titleInput: document.getElementById("adTitleInput"),
    formatSelect: document.getElementById("adFormatSelect"),
    manualOffset: document.getElementById("adManualOffset"),
    vocalGain: document.getElementById("adVocalGain"),
    vocalGainVal: document.getElementById("adVocalGainVal"),
    bgGain: document.getElementById("adBgGain"),
    bgGainVal: document.getElementById("adBgGainVal"),
    reverbSlider: document.getElementById("adReverbSlider"),
    reverbVal: document.getElementById("adReverbVal"),
    spatialReverbCheck: document.getElementById("adSpatialReverbCheck"),
    autoLevelCheck: document.getElementById("adAutoLevelCheck"),
    muteIntroCheck: document.getElementById("adMuteIntroCheck"),
    muteCreditsCheck: document.getElementById("adMuteCreditsCheck"),
    hqModeCheck: document.getElementById("adHqModeCheck"),
    videoModeSelect: document.getElementById("adVideoModeSelect"),
    autoAnalyzeBtn: document.getElementById("adAutoAnalyzeBtn"),
    autoAnalyzeNotes: document.getElementById("adAutoAnalyzeNotes"),
    startBtn: document.getElementById("adStartBtn"),
    statusConsole: document.getElementById("adStatusConsole"),
    stageTitle: document.getElementById("adStageTitle"),
    stageDetail: document.getElementById("adStageDetail"),
    pctReadout: document.getElementById("adPctReadout"),
    progressFill: document.getElementById("adProgressFill"),
    metricTime: document.getElementById("adMetricTime"),
    metricOffset: document.getElementById("adMetricOffset"),
    metricGain: document.getElementById("adMetricGain"),
    metricPeak: document.getElementById("adMetricPeak"),
    anchorBadge: document.getElementById("adAnchorBadge"),
    syncCanvas: document.getElementById("adSyncCanvas"),
    syncSummary: document.getElementById("adSyncSummary"),
    heightBadge: document.getElementById("adHeightBadge"),
    heightCanvas: document.getElementById("adHeightCanvas"),
    heightSummary: document.getElementById("adHeightSummary"),
    outputsBox: document.getElementById("adOutputsBox"),
    outputsList: document.getElementById("adOutputsList"),
  };

  if (!els.startBtn) return;

  let pollTimer = null;
  let initialized = false;
  let lastResultRef = null;

  function fmtDuration(sec) {
    if (!sec || sec <= 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const h = Math.floor(m / 60);
    if (h > 0) return `${h}h ${String(m % 60).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function renderMediaMeta(container, m, isMovie) {
    if (!container || !m) return;
    container.innerHTML = "";
    container.style.display = "flex";
    const tags = [];
    if (m.isAtmos) tags.push({ text: "DOLBY ATMOS JOC", cls: "accent" });
    tags.push({ text: `${m.codec} • ${m.channels} kan.`, cls: "" });
    if (m.hasVideo && m.videoCodec) tags.push({ text: `Wideo: ${m.videoCodec}`, cls: "" });
    tags.push({ text: `Czas: ${fmtDuration(m.durationSec)}`, cls: "" });
    tags.push({ text: `${m.sizeMb} MB`, cls: "" });

    for (const t of tags) {
      const span = document.createElement("span");
      span.className = "ad-meta-tag" + (t.cls ? ` ${t.cls}` : "");
      span.textContent = t.text;
      container.appendChild(span);
    }

    if (isMovie && els.titleInput && !els.titleInput.value.trim()) {
      els.titleInput.value = `${m.stem} (PL Dubbing Atmos)`;
    }
  }

  async function initAutoDubNative(force = false) {
    if (initialized && !force) {
      pollStatus();
      return;
    }
    if (els.statusPill) els.statusPill.textContent = "Łączenie z silnikiem :8850...";
    try {
      const hRes = await fetch("/api/autodub/health");
      const hData = await hRes.json();
      if (!hData.ok) {
        if (els.statusPill) els.statusPill.textContent = hData.error || "Silnik AutoDub niedostępny";
        if (els.gpuPill) els.gpuPill.textContent = "GPU: Offline";
        return;
      }

      const info = hData.systemInfo || (await (await fetch(`${API_BASE}/system-info`)).json());
      if (info.cudaAvailable) {
        if (els.gpuPill) els.gpuPill.textContent = `GPU: ${info.gpuName} (${info.vramGb} GB CUDA)`;
      } else {
        if (els.gpuPill) els.gpuPill.textContent = "Tryb CPU (brak CUDA)";
      }
      if (els.cavernPill) {
        els.cavernPill.textContent = info.cavernFound ? "Cavernize 5.1.2: Aktywny" : "FFmpeg 5.1.2 Fallback";
      }
      if (els.statusPill) {
        const gpuShort = info.gpuName || "CUDA/CPU";
        els.statusPill.textContent = `Silnik aktywny • ${gpuShort}`;
      }
      initialized = true;
      drawSyncGraph(null);
      drawHeightGraph(null);
      pollStatus();
    } catch (err) {
      if (els.statusPill) els.statusPill.textContent = `Błąd połączenia: ${err.message}`;
    }
  }

  window.initAutoDubNative = initAutoDubNative;

  async function pickFromDisk(kind) {
    const btn = kind === "movie" ? els.pickMovieBtn : els.pickDubBtn;
    btn.disabled = true;
    try {
      if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.pick_movie_file === "function") {
        const picked = await window.pywebview.api.pick_movie_file();
        if (picked && picked.cancelled) return;
        if (picked && picked.ok && picked.path) {
          if (kind === "movie") {
            els.moviePath.value = picked.path;
            await inspectTypedPath(els.moviePath, els.movieMeta, true);
          } else {
            els.dubPath.value = picked.path;
            await inspectTypedPath(els.dubPath, els.dubMeta, false);
          }
          return;
        }
      }
      const res = await fetch(`${API_BASE}/pick-file?kind=${encodeURIComponent(kind)}`, { method: "POST" });
      const data = await res.json();
      if (data.ok && data.media) {
        if (kind === "movie") {
          els.moviePath.value = data.media.path;
          renderMediaMeta(els.movieMeta, data.media, true);
        } else {
          els.dubPath.value = data.media.path;
          renderMediaMeta(els.dubMeta, data.media, false);
        }
      }
    } catch (err) {
      els.stageDetail.textContent = `Nie udało się otworzyć okna wyboru pliku: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  async function inspectTypedPath(inputEl, metaEl, isMovie) {
    const raw = inputEl.value.trim();
    if (!raw) return;
    try {
      const res = await fetch(`${API_BASE}/inspect-path`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: raw }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        renderMediaMeta(metaEl, data.media, isMovie);
      }
    } catch (_) {}
  }

  function setupDragDrop(cardEl, inputEl, metaEl, isMovie) {
    if (!cardEl) return;
    cardEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      cardEl.classList.add("dragover");
    });
    cardEl.addEventListener("dragleave", () => cardEl.classList.remove("dragover"));
    cardEl.addEventListener("drop", async (e) => {
      e.preventDefault();
      cardEl.classList.remove("dragover");
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (file.size > 1500 * 1024 * 1024) {
        els.stageDetail.textContent = "Plik ma ponad 1.5 GB — użyj przycisku „Wybierz z dysku PC” (odczyt bez kopiowania).";
        return;
      }
      els.stageTitle.textContent = "Wczytywanie upuszczonego pliku...";
      els.stageDetail.textContent = file.name;
      const fd = new FormData();
      fd.append("file", file);
      try {
        const res = await fetch(`${API_BASE}/upload-temp`, { method: "POST", body: fd });
        const data = await res.json();
        if (res.ok && data.ok) {
          inputEl.value = data.media.path;
          renderMediaMeta(metaEl, data.media, isMovie);
          els.stageTitle.textContent = "Plik wczytany";
          els.stageDetail.textContent = `Gotowy: ${data.media.name}`;
        } else {
          els.stageDetail.textContent = data.detail || "Błąd wgrywania pliku.";
        }
      } catch (err) {
        els.stageDetail.textContent = `Błąd wgrywania: ${err.message}`;
      }
    });
  }

  function drawSyncGraph(alignment) {
    const canvas = els.syncCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = "#191919";
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (H / 4) * i;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    const anchors = alignment?.anchors || [];
    const segments = alignment?.segments || [];
    if (anchors.length === 0 && segments.length === 0) {
      ctx.fillStyle = "#8a8a8a";
      ctx.font = "11px 'Cascadia Code', monospace";
      ctx.textAlign = "center";
      ctx.fillText("Wykres punktów synchronizacji pojawi się po analizie Auto-Sync", W / 2, H / 2);
      return;
    }

    const padL = 62, padR = 18, padT = 18, padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxT = Math.max(1, ...anchors.map((a) => a.movie_time_sec), ...segments.map((s) => s.movie_end_sec));
    const allOffsetsMs = [
      ...anchors.map((a) => a.offset_sec * 1000),
      ...segments.flatMap((s) => [s.offset_start_ms, s.offset_end_ms]),
    ];
    let minOff = Math.min(...allOffsetsMs);
    let maxOff = Math.max(...allOffsetsMs);
    if (maxOff - minOff < 40) {
      const mid = 0.5 * (minOff + maxOff);
      minOff = mid - 25;
      maxOff = mid + 25;
    } else {
      const margin = (maxOff - minOff) * 0.15;
      minOff -= margin;
      maxOff += margin;
    }

    const xOf = (t) => padL + (t / maxT) * plotW;
    const yOf = (ms) => padT + (1 - (ms - minOff) / (maxOff - minOff)) * plotH;

    ctx.fillStyle = "#9d9d9d";
    ctx.font = "10.5px 'Cascadia Code', monospace";
    ctx.textAlign = "right";
    ctx.fillText(`${maxOff >= 0 ? "+" : ""}${Math.round(maxOff)} ms`, padL - 8, padT + 8);
    ctx.fillText(`${minOff >= 0 ? "+" : ""}${Math.round(minOff)} ms`, padL - 8, padT + plotH);

    ctx.textAlign = "left";
    ctx.fillText("0:00", padL, H - 6);
    ctx.textAlign = "right";
    ctx.fillText(fmtDuration(maxT), W - padR, H - 6);

    ctx.strokeStyle = "#e5c07b";
    ctx.lineWidth = 2.2;
    for (const seg of segments) {
      ctx.beginPath();
      ctx.moveTo(xOf(seg.movie_start_sec), yOf(seg.offset_start_ms));
      ctx.lineTo(xOf(seg.movie_end_sec), yOf(seg.offset_end_ms));
      ctx.stroke();
    }

    for (const a of anchors) {
      ctx.beginPath();
      ctx.arc(xOf(a.movie_time_sec), yOf(a.offset_sec * 1000), 3.2, 0, Math.PI * 2);
      ctx.fillStyle = "#60cdff";
      ctx.fill();
    }
  }

  function drawHeightGraph(heightAct) {
    const canvas = els.heightCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = "#191919";
    ctx.fillRect(0, 0, W, H);

    const values = heightAct?.values || [];
    if (values.length === 0) {
      ctx.fillStyle = "#8a8a8a";
      ctx.font = "11px 'Cascadia Code', monospace";
      ctx.textAlign = "center";
      ctx.fillText("Wykres 0..1 aktywności kanałów górnych TopL/TopR pojawi się po konwersji", W / 2, H / 2);
      return;
    }

    const padL = 44, padR = 16, padT = 16, padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const dur = Math.max(1, heightAct.durationSec || 1);

    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.fillStyle = "#9d9d9d";
    ctx.font = "10.5px 'Cascadia Code', monospace";
    ctx.textAlign = "right";
    for (const lvl of [0.0, 0.5, 1.0]) {
      const y = padT + (1 - lvl) * plotH;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillText(lvl.toFixed(1), padL - 7, y + 4);
    }

    ctx.textAlign = "left";
    ctx.fillText("0:00", padL, H - 5);
    ctx.textAlign = "center";
    ctx.fillText(fmtDuration(dur * 0.5), padL + plotW * 0.5, H - 5);
    ctx.textAlign = "right";
    ctx.fillText(fmtDuration(dur), W - padR, H - 5);

    const n = values.length;
    const xOf = (i) => padL + (i / Math.max(1, n - 1)) * plotW;
    const yOf = (v) => padT + (1 - Math.max(0, Math.min(1, v))) * plotH;

    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, "rgba(96, 205, 255, 0.42)");
    grad.addColorStop(1, "rgba(96, 205, 255, 0.03)");

    ctx.beginPath();
    ctx.moveTo(xOf(0), padT + plotH);
    for (let i = 0; i < n; i++) ctx.lineTo(xOf(i), yOf(values[i]));
    ctx.lineTo(xOf(n - 1), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      if (i === 0) ctx.moveTo(xOf(i), yOf(values[i]));
      else ctx.lineTo(xOf(i), yOf(values[i]));
    }
    ctx.strokeStyle = "#60cdff";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    if (els.heightBadge) {
      els.heightBadge.textContent = `Aktywne: ${heightAct.activePct ?? 0}% • Szczyt: ${heightAct.peakDbfs ?? -180} dBFS`;
    }
    if (els.heightSummary) {
      const tops = heightAct.topMoments || [];
      if (tops.length === 0) {
        els.heightSummary.textContent = "W tym pliku kanały górne TopL/TopR są całkowicie ciche (0.0).";
      } else {
        const listStr = tops.map((m) => `${fmtDuration(m.timeSec)} (${m.value.toFixed(2)})`).join(", ");
        els.heightSummary.textContent = `Najmocniejsze momenty nad głową (TopL/TopR): ${listStr}.`;
      }
    }
  }

  function renderOutputs(outputs) {
    if (!els.outputsList || !els.outputsBox) return;
    els.outputsList.innerHTML = "";
    if (!outputs || outputs.length === 0) {
      els.outputsBox.style.display = "none";
      return;
    }
    els.outputsBox.style.display = "block";
    for (const item of outputs) {
      const row = document.createElement("div");
      row.className = "lib-item";
      const label = document.createElement("span");
      label.className = "lib-title";
      label.textContent = `${item.name} (${item.sizeMb} MB)`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Pokaż w Eksploratorze";
      btn.addEventListener("click", () => {
        fetch(`${API_BASE}/open-output-folder`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: item.path }),
        });
      });
      row.appendChild(label);
      row.appendChild(btn);
      els.outputsList.appendChild(row);
    }
  }

  async function pollStatus() {
    try {
      const res = await fetch(`${API_BASE}/status`);
      if (!res.ok) return;
      const st = await res.json();

      const pct = Math.round((st.progress || 0) * 100);
      els.pctReadout.textContent = `${pct}%`;
      els.progressFill.style.width = `${pct}%`;
      els.stageTitle.textContent = st.stage || "Gotowy";
      els.metricTime.textContent = `${(st.elapsedSec || 0).toFixed(1)} s`;

      if (st.error) {
        els.statusConsole.classList.add("is-error");
        els.stageDetail.textContent = st.error;
        els.startBtn.disabled = false;
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        return;
      }

      els.statusConsole.classList.remove("is-error");
      els.stageDetail.textContent = st.message || "";
      els.startBtn.disabled = Boolean(st.busy);

      if (st.result) {
        const al = st.result.alignment || {};
        const ms = st.result.mixStats || {};
        const offMs = al.globalOffsetMs ?? 0;
        els.metricOffset.textContent = `${offMs >= 0 ? "+" : ""}${offMs} ms`;
        els.metricGain.textContent = `${(ms.appliedVocalGainDb ?? 0) >= 0 ? "+" : ""}${ms.appliedVocalGainDb ?? 0} dB`;
        els.metricPeak.textContent = `${ms.peakDbfs ?? 0} dBFS`;
        els.anchorBadge.textContent = `${(al.anchors || []).length} kotwic • ${(al.segments || []).length} sekcji`;
        els.syncSummary.textContent = al.summary || "";
        drawSyncGraph(al);
        drawHeightGraph(st.result.heightActivity);
        renderOutputs(st.result.outputs);

        // Auto-refresh main MyAtmos library when a new dubbing finishes
        const refKey = JSON.stringify((st.result.outputs || []).map((o) => o.path));
        if (refKey !== lastResultRef) {
          lastResultRef = refKey;
          if (typeof refreshLibrary === "function") refreshLibrary();
        }
      }

      if (!st.busy && pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    } catch (_) {}
  }

  async function startJob() {
    const moviePath = els.moviePath.value.trim();
    const dubPath = els.dubPath.value.trim();
    if (!moviePath || !dubPath) {
      els.stageTitle.textContent = "Brak wybranych plików";
      els.stageDetail.textContent = "Wybierz najpierw plik filmu (5.1/Atmos) oraz plik polskiego dubbingu.";
      return;
    }

    const manualRaw = els.manualOffset.value.trim();
    const videoMode = els.videoModeSelect
      ? els.videoModeSelect.value
      : (els.reencodeCheck && els.reencodeCheck.checked ? "h264_hq" : "copy");
    const payload = {
      moviePath,
      dubPath,
      title: els.titleInput.value.trim(),
      outputFormat: els.formatSelect.value,
      vocalGainDb: parseFloat(els.vocalGain.value),
      bgGainDb: parseFloat(els.bgGain.value),
      autoLevel: els.autoLevelCheck.checked,
      muteIntroBumper: els.muteIntroCheck.checked,
      muteCreditsLector: els.muteCreditsCheck.checked,
      spatialPolishReverb: els.spatialReverbCheck.checked,
      spatialReverbDb: parseFloat(els.reverbSlider.value),
      hqMode: els.hqModeCheck.checked,
      videoMode,
      reencodeVideo: videoMode !== "copy",
      manualOffsetMs: manualRaw !== "" ? parseFloat(manualRaw) : null,
    };

    els.startBtn.disabled = true;
    els.outputsBox.style.display = "none";

    try {
      const res = await fetch(`${API_BASE}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        els.stageTitle.textContent = "Nie uruchomiono";
        els.stageDetail.textContent = data.detail || "Błąd uruchamiania zadania.";
        els.startBtn.disabled = false;
        return;
      }
      if (!pollTimer) pollTimer = setInterval(pollStatus, 700);
      pollStatus();
    } catch (err) {
      els.stageDetail.textContent = `Błąd połączenia: ${err.message}`;
      els.startBtn.disabled = false;
    }
  }

  els.pickMovieBtn.addEventListener("click", () => pickFromDisk("movie"));
  els.pickDubBtn.addEventListener("click", () => pickFromDisk("dub"));
  els.moviePath.addEventListener("change", () => inspectTypedPath(els.moviePath, els.movieMeta, true));
  els.dubPath.addEventListener("change", () => inspectTypedPath(els.dubPath, els.dubMeta, false));

  setupDragDrop(els.movieDrop, els.moviePath, els.movieMeta, true);
  setupDragDrop(els.dubDrop, els.dubPath, els.dubMeta, false);

  els.vocalGain.addEventListener("input", () => {
    const v = parseFloat(els.vocalGain.value);
    els.vocalGainVal.textContent = `${v >= 0 ? "+" : ""}${v.toFixed(1)} dB`;
  });
  els.bgGain.addEventListener("input", () => {
    const v = parseFloat(els.bgGain.value);
    els.bgGainVal.textContent = `${v >= 0 ? "+" : ""}${v.toFixed(1)} dB`;
  });
  els.reverbSlider.addEventListener("input", () => {
    const v = parseFloat(els.reverbSlider.value);
    els.reverbVal.textContent = `${v >= 0 ? "+" : ""}${v.toFixed(1)} dB`;
  });
  async function runAutoAnalyze() {
    const moviePath = els.moviePath.value.trim();
    const dubPath = els.dubPath.value.trim();
    if (!moviePath || !dubPath) {
      els.stageTitle.textContent = "Brak wybranych plików";
      els.stageDetail.textContent = "Wybierz najpierw film oryginalny i plik polskiego dubbingu, aby uruchomić skan GPU.";
      return;
    }
    if (els.autoAnalyzeBtn) {
      els.autoAnalyzeBtn.disabled = true;
      els.autoAnalyzeBtn.textContent = "Skanowanie GPU...";
    }
    if (els.autoAnalyzeNotes) {
      els.autoAnalyzeNotes.style.display = "block";
      els.autoAnalyzeNotes.textContent = "Analizowanie głośności, kodeka i kanałów na karcie graficznej...";
    }
    try {
      const res = await fetch(`${API_BASE}/auto-analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ moviePath, dubPath }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (els.autoAnalyzeNotes) els.autoAnalyzeNotes.textContent = data.detail || "Błąd auto-analizy.";
        return;
      }
      const r = data.recommended || {};
      if (r.outputFormat) els.formatSelect.value = r.outputFormat;
      if (r.vocalGainDb != null) {
        els.vocalGain.value = r.vocalGainDb;
        els.vocalGainVal.textContent = `${r.vocalGainDb >= 0 ? "+" : ""}${Number(r.vocalGainDb).toFixed(1)} dB`;
      }
      if (r.bgGainDb != null) {
        els.bgGain.value = r.bgGainDb;
        els.bgGainVal.textContent = `${r.bgGainDb >= 0 ? "+" : ""}${Number(r.bgGainDb).toFixed(1)} dB`;
      }
      if (r.spatialReverbDb != null) {
        els.reverbSlider.value = r.spatialReverbDb;
        els.reverbVal.textContent = `${r.spatialReverbDb >= 0 ? "+" : ""}${Number(r.spatialReverbDb).toFixed(1)} dB`;
      }
      els.spatialReverbCheck.checked = Boolean(r.spatialPolishReverb);
      els.autoLevelCheck.checked = Boolean(r.autoLevel);
      els.muteIntroCheck.checked = Boolean(r.muteIntroBumper);
      els.muteCreditsCheck.checked = Boolean(r.muteCreditsLector);
      els.hqModeCheck.checked = Boolean(r.hqMode);
      if (els.videoModeSelect) {
        els.videoModeSelect.value = r.videoMode || (r.reencodeVideo ? "h264_hq" : "copy");
      }
      if (els.reencodeCheck) {
        els.reencodeCheck.checked = Boolean(r.reencodeVideo);
      }
      els.manualOffset.value = r.manualOffsetMs != null ? String(r.manualOffsetMs) : "";

      if (els.autoAnalyzeNotes) {
        const header = `Auto-dobór (${data.device}, ${data.elapsedSec} s): `;
        els.autoAnalyzeNotes.textContent = header + (data.notes || []).join(" • ");
      }
    } catch (err) {
      if (els.autoAnalyzeNotes) els.autoAnalyzeNotes.textContent = `Błąd analizy: ${err.message}`;
    } finally {
      if (els.autoAnalyzeBtn) {
        els.autoAnalyzeBtn.disabled = false;
        els.autoAnalyzeBtn.textContent = "Auto-dobór parametrów (GPU)";
      }
    }
  }

  if (els.autoAnalyzeBtn) {
    els.autoAnalyzeBtn.addEventListener("click", runAutoAnalyze);
  }
  els.startBtn.addEventListener("click", startJob);

  drawSyncGraph(null);
  drawHeightGraph(null);
})();
