/* MyAtmos OS — Wbudowana Przeglądarka (Spotify / YouTube Music / YouTube) + Odtwarzacz MP3/MP4 5.1.2 */

(function () {
  const $ = (id) => document.getElementById(id);

  const SERVICES = {
    spotify: { name: "Spotify",       url: "https://open.spotify.com" },
    ytmusic: { name: "YouTube Music", url: "https://music.youtube.com" },
    youtube: { name: "YouTube",       url: "https://www.youtube.com" },
  };

  const CH_DEFS = [
    { key: "FL",   label: "FL",   pos: [-2.4,  0.0, -2.4], color: "#60cdff" },
    { key: "FR",   label: "FR",   pos: [ 2.4,  0.0, -2.4], color: "#38a3f1" },
    { key: "C",    label: "C",    pos: [ 0.0,  0.0, -2.8], color: "#6ccb5f" },
    { key: "LFE",  label: "LFE",  pos: [ 0.0, -0.8, -2.2], color: "#ffb900" },
    { key: "SL",   label: "SL",   pos: [-2.8,  0.0,  1.8], color: "#f78166" },
    { key: "SR",   label: "SR",   pos: [ 2.8,  0.0,  1.8], color: "#ff99a4" },
    { key: "TopL", label: "TopL", pos: [-1.8,  2.6, -0.5], color: "#d99ef0" },
    { key: "TopR", label: "TopR", pos: [ 1.8,  2.6, -0.5], color: "#c586c0" },
  ];

  const PRESETS = {
    all_channel: { FL: 1.0, FR: 1.0, C: 0.78, LFE: 1.15, SL: 0.95, SR: 0.95, TopL: 0.85, TopR: 0.85 },
    concert:     { FL: 1.0, FR: 1.0, C: 0.55, LFE: 0.95, SL: 0.72, SR: 0.72, TopL: 0.68, TopR: 0.68 },
    club:        { FL: 1.0, FR: 1.0, C: 0.82, LFE: 1.45, SL: 1.00, SR: 1.00, TopL: 0.95, TopR: 0.95 },
  };

  // Compact built-in AutoEQ 5-band headphone profiles (dB at 60, 250, 1000, 4000, 10000 Hz)
  const AUTOEQ_PROFILES = {
    flat:       [ 0.0,  0.0,  0.0,  0.0,  0.0],
    xm5:        [-2.5, -2.0,  0.8,  2.4,  1.2],
    xm4:        [-3.2, -2.4,  0.6,  2.8,  1.5],
    airpods2:   [-0.8, -0.5,  0.5,  1.8,  1.0],
    buds3pro:   [-1.2, -0.6,  0.4,  1.5,  0.8],
    hyperx2:    [-1.5, -1.0,  1.2,  2.6, -1.8],
    hd600:      [ 3.5,  0.5, -0.5,  0.4,  1.2],
    dt770:      [-1.0,  1.5,  0.5, -1.2, -3.5],
    jbl:        [-2.2, -1.5,  0.8,  2.0,  1.0],
    cinema_vox: [-1.5, -1.0,  3.5,  3.0,  0.5],
  };
  const EQ_FREQS = [60, 250, 1000, 4000, 10000];

  let musicBound = false;
  let activeService = "spotify";
  let activeMusicSubTab = "browser"; // "browser" | "local"
  let isMusicTabVisible = false;
  let audioCtx = null;
  let mediaSrc = null;
  let masterGain = null;
  let masterAnalyser = null;
  let eqNodes = [];
  let normalMixGain = null;
  let karaokeMixGain = null;
  let karaokeEnabled = false;
  let vizEnabled = false;
  let chGains = {};
  let chAnalysers = {};
  let activePreset = "all_channel";
  let playlist = [];
  let currentIndex = -1;
  let vuRaf = null;
  let boundsTimer = null;

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
  }

  function hasNativeEmbedBridge() {
    return !!(window.pywebview && window.pywebview.api && typeof window.pywebview.api.embed_browser_show === "function");
  }

  function getViewportClipRect() {
    const vp = $("musicBrowserViewport");
    if (!vp) return null;
    const r = vp.getBoundingClientRect();
    if (r.width < 120 || r.height < 120) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height, dpr: window.devicePixelRatio || 1 };
  }

  async function ensureHardware512Active() {
    try {
      const r = await fetch("/api/live/status");
      if (!r.ok) return;
      const d = await r.json();
      if (!d.running) {
        await fetch("/api/live/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ loopbackIndex: "default", upmixMode: "all_channel" }),
        });
      }
      refreshLiveStatus();
    } catch (_) {}
  }

  async function showEmbeddedService(svcKey, forceFallbackWindow = false) {
    activeService = SERVICES[svcKey] ? svcKey : "spotify";
    const svc = SERVICES[activeService];

    document.querySelectorAll("[data-music-svc]").forEach((btn) => {
      btn.classList.toggle("primary", btn.dataset.musicSvc === activeService);
    });

    const st = $("musicBrowserStatus");
    const ph = $("musicBrowserPlaceholder");

    if (hasNativeEmbedBridge()) {
      const rect = getViewportClipRect();
      if (!rect) return;
      if (ph) ph.textContent = `Otwarte w oknie aplikacji: ${svc.name} (dane logowania zapisane)`;
      try {
        await window.pywebview.api.embed_browser_show(
          svc.url,
          rect.left,
          rect.top,
          rect.width,
          rect.height,
          rect.dpr
        );
        if (st) st.textContent = `${svc.name} aktywne w oknie aplikacji — zaloguj się raz, wybieraj piosenki, a dźwięk poleci na wszystkie 8 kanałów.`;
        ensureHardware512Active();
      } catch (err) {
        if (st) st.textContent = `Błąd wbudowanego okna: ${err.message || err}`;
      }
      return;
    }

    // Fallback when opened in an external browser (Chrome/Edge) instead of MyAtmos3D.exe
    if (ph) {
      ph.innerHTML = `<div>Tryb przeglądarki zewnętrznej — kliknij przycisk <strong>${esc(svc.name)}</strong> powyżej, aby otworzyć dedykowane okno ${esc(svc.name)} (z zapisem logowania i dźwiękiem 5.1.2).</div>`;
    }
    if (forceFallbackWindow) {
      try {
        const r = await fetch("/api/browser/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: svc.url,
            title: `MyAtmos — ${svc.name} (5.1.2)`,
            autoAllChannel: true,
          }),
        });
        const d = await r.json();
        if (st) st.textContent = d.ok ? `Otwarto okno ${svc.name} (zapisywanie logowania włączone).` : (d.error || "Błąd otwierania okna.");
        refreshLiveStatus();
      } catch (err) {
        if (st) st.textContent = `Błąd: ${err.message}`;
      }
    }
  }

  function syncEmbeddedBounds() {
    if (!isMusicTabVisible || activeMusicSubTab !== "browser" || !hasNativeEmbedBridge()) return;
    const rect = getViewportClipRect();
    if (!rect) return;
    window.pywebview.api.embed_browser_bounds(
      rect.left,
      rect.top,
      rect.width,
      rect.height,
      rect.dpr
    ).catch(() => {});
  }

  function scheduleSyncBounds() {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(syncEmbeddedBounds, 80);
  }

  function setMusicSubTab(sub) {
    activeMusicSubTab = sub === "local" ? "local" : "browser";
    const brPane = $("musicSubPaneBrowser");
    const loPane = $("musicSubPaneLocal");
    if (brPane) brPane.style.display = activeMusicSubTab === "browser" ? "flex" : "none";
    if (loPane) loPane.style.display = activeMusicSubTab === "local" ? "block" : "none";
    $("musicSubTabBrowserBtn")?.classList.toggle("primary", activeMusicSubTab === "browser");
    $("musicSubTabLocalBtn")?.classList.toggle("primary", activeMusicSubTab === "local");
    document.body.classList.toggle("music-browser-active", isMusicTabVisible && activeMusicSubTab === "browser");
    if (activeMusicSubTab === "browser") {
      const mainArea = document.querySelector(".main-area");
      if (mainArea) mainArea.scrollTop = 0;
      setTimeout(() => showEmbeddedService(activeService, false), 60);
    } else if (hasNativeEmbedBridge()) {
      window.pywebview.api.embed_browser_hide().catch(() => {});
    }
  }

  function hideEmbeddedMusicBrowser() {
    isMusicTabVisible = false;
    document.body.classList.remove("music-browser-active");
    if (vuRaf) {
      cancelAnimationFrame(vuRaf);
      vuRaf = null;
    }
    if (hasNativeEmbedBridge()) {
      window.pywebview.api.embed_browser_hide().catch(() => {});
    }
  }

  // ---- Local MP3 / MP4 All-Channel 5.1.2 Web Audio Engine ----
  function ensureAudioGraph() {
    const mediaEl = $("musicMediaEl");
    if (!mediaEl) return;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
      mediaSrc = audioCtx.createMediaElementSource(mediaEl);

      const splitter = audioCtx.createChannelSplitter(2);
      mediaSrc.connect(splitter);

      masterGain = audioCtx.createGain();
      masterGain.gain.value = Number($("musicVolSlider")?.value || 85) / 100;

      // AutoEQ 5-band parametric chain
      eqNodes = EQ_FREQS.map((freq, idx) => {
        const f = audioCtx.createBiquadFilter();
        f.type = idx === 0 ? "lowshelf" : (idx === EQ_FREQS.length - 1 ? "highshelf" : "peaking");
        f.frequency.value = freq;
        f.Q.value = 1.0;
        f.gain.value = 0;
        return f;
      });
      masterAnalyser = audioCtx.createAnalyser();
      masterAnalyser.fftSize = 256;
      masterAnalyser.smoothingTimeConstant = 0.78;

      const limiter = audioCtx.createDynamicsCompressor();
      limiter.threshold.value = -2.0;
      limiter.knee.value = 6.0;
      limiter.ratio.value = 8.0;

      let chain = masterGain;
      eqNodes.forEach((f) => { chain.connect(f); chain = f; });
      chain.connect(masterAnalyser);
      masterAnalyser.connect(limiter);
      limiter.connect(audioCtx.destination);

      // Karaoke vocal-cancel bus (L - R side + lowpass <180Hz bass retention)
      normalMixGain = audioCtx.createGain();
      normalMixGain.gain.value = karaokeEnabled ? 0.0 : 1.0;
      karaokeMixGain = audioCtx.createGain();
      karaokeMixGain.gain.value = karaokeEnabled ? 1.0 : 0.0;

      const invR = audioCtx.createGain();
      invR.gain.value = -1.0;
      splitter.connect(invR, 1);

      const karSide = audioCtx.createGain();
      karSide.gain.value = 0.85;
      splitter.connect(karSide, 0);
      invR.connect(karSide);

      const karBass = audioCtx.createBiquadFilter();
      karBass.type = "lowpass";
      karBass.frequency.value = 180;
      splitter.connect(karBass, 0);
      splitter.connect(karBass, 1);

      karSide.connect(karaokeMixGain);
      karBass.connect(karaokeMixGain);
      karaokeMixGain.connect(masterGain);

      const monoSum = audioCtx.createGain();
      monoSum.gain.value = 0.5;
      splitter.connect(monoSum, 0);
      splitter.connect(monoSum, 1);

      const lfeFilter = audioCtx.createBiquadFilter();
      lfeFilter.type = "lowpass";
      lfeFilter.frequency.value = 120;
      monoSum.connect(lfeFilter);

      const slDelay = audioCtx.createDelay(0.1);
      slDelay.delayTime.value = 0.008;
      splitter.connect(slDelay, 0);
      const srDelay = audioCtx.createDelay(0.1);
      srDelay.delayTime.value = 0.008;
      splitter.connect(srDelay, 1);

      const topLDelay = audioCtx.createDelay(0.1);
      topLDelay.delayTime.value = 0.014;
      splitter.connect(topLDelay, 0);
      const topRDelay = audioCtx.createDelay(0.1);
      topRDelay.delayTime.value = 0.014;
      splitter.connect(topRDelay, 1);

      const srcByKey = {
        FL:   { node: splitter, outIdx: 0 },
        FR:   { node: splitter, outIdx: 1 },
        C:    { node: monoSum,  outIdx: 0 },
        LFE:  { node: lfeFilter, outIdx: 0 },
        SL:   { node: slDelay,  outIdx: 0 },
        SR:   { node: srDelay,  outIdx: 0 },
        TopL: { node: topLDelay, outIdx: 0 },
        TopR: { node: topRDelay, outIdx: 0 },
      };

      const preset = PRESETS[activePreset] || PRESETS.all_channel;
      CH_DEFS.forEach((ch) => {
        const gain = audioCtx.createGain();
        gain.gain.value = (preset[ch.key] ?? 0.9) * 0.34;
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;

        const panner = audioCtx.createPanner();
        panner.panningModel = "HRTF";
        panner.distanceModel = "inverse";
        panner.refDistance = 1.0;
        panner.positionX.value = ch.pos[0];
        panner.positionY.value = ch.pos[1];
        panner.positionZ.value = ch.pos[2];

        const s = srcByKey[ch.key];
        s.node.connect(gain, s.outIdx);
        gain.connect(analyser);
        analyser.connect(panner);
        panner.connect(normalMixGain);
        normalMixGain.connect(masterGain);

        chGains[ch.key] = gain;
        chAnalysers[ch.key] = analyser;
      });
      applyAutoEq($("musicAutoEqSelect")?.value || "flat");
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }

  function applyPreset(name) {
    activePreset = PRESETS[name] ? name : "all_channel";
    const p = PRESETS[activePreset];
    Object.entries(p).forEach(([k, v]) => {
      if (chGains[k] && audioCtx) {
        chGains[k].gain.setTargetAtTime(v * 0.34, audioCtx.currentTime, 0.04);
      }
    });
  }

  function renderVuGrid() {
    const grid = $("musicVuGrid");
    if (!grid) return;
    grid.innerHTML = CH_DEFS.map((c) => `
      <div class="cv-metric-card" style="padding:8px 10px;">
        <div class="cv-ch-name" style="margin-bottom:6px;">
          <span>${c.label}</span>
          <span class="cv-legend-dot" style="background:${c.color};"></span>
        </div>
        <div style="height:8px; background:#141414; border-radius:4px; overflow:hidden; border:1px solid rgba(255,255,255,0.08);">
          <div id="musicVuBar_${c.key}" style="height:100%; width:0%; background:${c.color}; transition:width 45ms linear;"></div>
        </div>
      </div>
    `).join("");
  }

  function applyAutoEq(profileKey) {
    const gains = AUTOEQ_PROFILES[profileKey] || AUTOEQ_PROFILES.flat;
    if (!audioCtx || !eqNodes.length) return;
    gains.forEach((db, idx) => {
      if (eqNodes[idx]) {
        eqNodes[idx].gain.setTargetAtTime(db, audioCtx.currentTime, 0.04);
      }
    });
  }

  function setKaraokeMode(enabled) {
    karaokeEnabled = !!enabled;
    const btn = $("musicKaraokeBtn");
    if (btn) {
      btn.classList.toggle("primary", karaokeEnabled);
      btn.textContent = karaokeEnabled ? "🎤 Karaoke: WŁ (Bez wokalu)" : "🎤 Tryb Karaoke";
    }
    if (audioCtx && normalMixGain && karaokeMixGain) {
      normalMixGain.gain.setTargetAtTime(karaokeEnabled ? 0.0 : 1.0, audioCtx.currentTime, 0.04);
      karaokeMixGain.gain.setTargetAtTime(karaokeEnabled ? 1.0 : 0.0, audioCtx.currentTime, 0.04);
    }
  }

  let vizPhase = 0;
  function drawVisualizerFrame(freqBuf) {
    const cv = $("musicVizCanvas");
    if (!cv || !vizEnabled) return;
    const ctx = cv.getContext("2d");
    const W = cv.width, H = cv.height;
    vizPhase += 0.018;

    ctx.fillStyle = "rgba(10, 12, 18, 0.24)";
    ctx.fillRect(0, 0, W, H);

    let bass = 0, highs = 0;
    for (let i = 0; i < 14; i++) bass += freqBuf[i] || 0;
    for (let i = 40; i < 96; i++) highs += freqBuf[i] || 0;
    bass /= (14 * 255);
    highs /= (56 * 255);

    const cx = W * 0.5, cy = H * 0.5;
    const baseR = Math.min(W, H) * (0.20 + bass * 0.14);

    // Outer ambient glow ring
    const grad = ctx.createRadialGradient(cx, cy, baseR * 0.3, cx, cy, baseR * 2.2);
    grad.addColorStop(0, karaokeEnabled ? "rgba(217, 158, 240, 0.28)" : "rgba(96, 205, 255, 0.28)");
    grad.addColorStop(1, "rgba(10, 12, 18, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, baseR * 2.2, 0, Math.PI * 2);
    ctx.fill();

    // Radial 64-bar 3D spectrum
    const bars = 64;
    for (let i = 0; i < bars; i++) {
      const val = (freqBuf[i] || 0) / 255;
      const ang = (i / bars) * Math.PI * 2 + vizPhase;
      const r1 = baseR;
      const r2 = baseR + val * Math.min(W, H) * 0.28;
      const hue = (195 + i * 2.6 + (karaokeEnabled ? 70 : 0)) % 360;
      ctx.strokeStyle = `hsla(${hue}, 90%, 66%, ${0.45 + val * 0.55})`;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
      ctx.stroke();
    }

    // Center badge
    ctx.fillStyle = "#e8f4ff";
    ctx.font = "600 13px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(karaokeEnabled ? "KARAOKE 5.1.2" : "ANTSONIC 5.1.2", cx, cy + 4);
  }

  function startVuLoop() {
    if (vuRaf) return;
    const buf = new Uint8Array(128);
    const freqBuf = new Uint8Array(128);
    const tick = () => {
      if (!isMusicTabVisible || activeMusicSubTab !== "local") {
        vuRaf = null;
        return;
      }
      vuRaf = requestAnimationFrame(tick);
      if (!audioCtx || audioCtx.state !== "running") return;
      CH_DEFS.forEach((c) => {
        const an = chAnalysers[c.key];
        const bar = $(`musicVuBar_${c.key}`);
        if (!an || !bar) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        const pct = Math.min(100, Math.round(rms * 380));
        bar.style.width = `${pct}%`;
      });
      if (vizEnabled && masterAnalyser) {
        masterAnalyser.getByteFrequencyData(freqBuf);
        drawVisualizerFrame(freqBuf);
      }
    };
    vuRaf = requestAnimationFrame(tick);
  }

  function renderPlaylist() {
    const listEl = $("musicPlaylist");
    if (!listEl) return;
    if (playlist.length === 0) {
      listEl.innerHTML = `<div class="hint" style="margin:6px 0;">Kliknij „+ Dodaj MP3 / MP4”, żeby wgrać własne utwory — zagrają na wszystkich 8 kanałach (5.1.2).</div>`;
      return;
    }
    listEl.innerHTML = playlist.map((item, idx) => `
      <div class="library-item ${idx === currentIndex ? "active" : ""}" data-music-idx="${idx}" style="cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 10px;">
        <div style="min-width:0;">
          <div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${idx === currentIndex ? "▶ " : ""}${esc(item.title)}</div>
          <div class="hint" style="margin:2px 0 0;">${esc(item.sub || "Wszystkie 8 kanałów 5.1.2")}</div>
        </div>
        <button class="secondary" data-music-del="${idx}" style="padding:4px 8px; font-size:11px;">✕</button>
      </div>
    `).join("");

    listEl.querySelectorAll("[data-music-idx]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-music-del]")) return;
        playTrackAt(Number(row.dataset.musicIdx));
      });
    });
    listEl.querySelectorAll("[data-music-del]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = Number(btn.dataset.musicDel);
        const removed = playlist.splice(i, 1)[0];
        if (removed?.isObjectUrl) URL.revokeObjectURL(removed.url);
        if (i === currentIndex) {
          currentIndex = -1;
          const m = $("musicMediaEl");
          if (m) { m.pause(); m.removeAttribute("src"); m.load(); }
        } else if (i < currentIndex) {
          currentIndex--;
        }
        renderPlaylist();
      });
    });
  }

  function playTrackAt(idx) {
    if (idx < 0 || idx >= playlist.length) return;
    currentIndex = idx;
    const item = playlist[idx];
    const mediaEl = $("musicMediaEl");
    const titleEl = $("musicNowPlaying");
    if (!mediaEl) return;

    ensureAudioGraph();
    startVuLoop();
    mediaEl.style.display = item.isVideo ? "block" : "none";
    mediaEl.src = item.url;
    mediaEl.play().catch((err) => {
      if (titleEl) titleEl.textContent = `Błąd odtwarzania: ${err.message}`;
    });
    if (titleEl) titleEl.textContent = `Gra na 8 kanałach (5.1.2): ${item.title}`;
    renderPlaylist();
  }

  function addLocalFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const firstNewIdx = playlist.length;
    files.forEach((f) => {
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      const isVideo = ["mp4", "mkv", "webm", "mov", "m4v"].includes(ext) && f.type.startsWith("video/");
      playlist.push({
        id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: f.name,
        sub: `${(f.size / (1024 * 1024)).toFixed(1)} MB • ${isVideo ? "MP4 Wideo" : "Audio"} → 5.1.2`,
        url: URL.createObjectURL(f),
        isVideo,
        isObjectUrl: true,
      });
    });
    renderPlaylist();
    if (currentIndex === -1) {
      playTrackAt(firstNewIdx);
    }
  }

  async function refreshLiveStatus() {
    const badge = $("musicLive512Badge");
    const toggleBtn = $("musicLive512Btn");
    try {
      const r = await fetch("/api/live/status");
      if (!r.ok) return;
      const d = await r.json();
      if (badge) {
        badge.textContent = d.running
          ? "Kino 5.1.2: AKTYWNE (Wszystkie kanały)"
          : "Kino 5.1.2: Gotowe";
      }
      if (toggleBtn) {
        toggleBtn.textContent = d.running
          ? "Kino 5.1.2: WŁĄCZONE (Zatrzymaj)"
          : "Kino 5.1.2: Włącz (Wszystkie kanały)";
        toggleBtn.dataset.running = d.running ? "1" : "0";
      }
    } catch (_) {}
  }

  function bindMusicUi() {
    if (musicBound) return;
    musicBound = true;
    renderVuGrid();
    renderPlaylist();

    // Service tabs (Spotify / YouTube Music / YouTube)
    document.querySelectorAll("[data-music-svc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        showEmbeddedService(btn.dataset.musicSvc, true);
      });
    });

    $("musicNavBackBtn")?.addEventListener("click", () => {
      if (hasNativeEmbedBridge()) window.pywebview.api.embed_browser_nav("back").catch(() => {});
    });
    $("musicNavFwdBtn")?.addEventListener("click", () => {
      if (hasNativeEmbedBridge()) window.pywebview.api.embed_browser_nav("forward").catch(() => {});
    });
    $("musicNavReloadBtn")?.addEventListener("click", () => {
      if (hasNativeEmbedBridge()) window.pywebview.api.embed_browser_nav("reload").catch(() => {});
    });

    // Open Spotify / YouTube as a separate floating desktop window
    $("musicFloatWinBtn")?.addEventListener("click", async () => {
      const svc = SERVICES[activeService] || SERVICES.spotify;
      const st = $("musicBrowserStatus");
      if (hasNativeEmbedBridge()) {
        window.pywebview.api.embed_browser_hide().catch(() => {});
      }
      try {
        const r = await fetch("/api/browser/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: svc.url,
            title: `AntSonic — ${svc.name} (5.1.2)`,
            autoAllChannel: true,
          }),
        });
        const d = await r.json();
        if (st) {
          st.textContent = d.ok
            ? `Otwarto ${svc.name} jako osobne pływające okno (logowanie zapisane, dźwięk 5.1.2 aktywny).`
            : (d.error || "Nie udało się otworzyć pływającego okna.");
        }
        refreshLiveStatus();
      } catch (err) {
        if (st) st.textContent = `Błąd: ${err.message}`;
      }
    });

    // Sub-tabs: Browser (full-height, no scroll fighting!) vs Local MP3 / Karaoke / Visualizer
    $("musicSubTabBrowserBtn")?.addEventListener("click", () => setMusicSubTab("browser"));
    $("musicSubTabLocalBtn")?.addEventListener("click", () => setMusicSubTab("local"));

    // Only update docked WebView2 bounds on actual window resize (never spam on scroll!)
    window.addEventListener("resize", scheduleSyncBounds);
    if (typeof ResizeObserver !== "undefined" && $("musicBrowserViewport")) {
      new ResizeObserver(scheduleSyncBounds).observe($("musicBrowserViewport"));
    }

    // Hardware 5.1.2 toggle
    $("musicLive512Btn")?.addEventListener("click", async () => {
      const btn = $("musicLive512Btn");
      const running = btn?.dataset.running === "1";
      const st = $("musicBrowserStatus");
      try {
        if (running) {
          await fetch("/api/live/stop", { method: "POST" });
        } else {
          const r = await fetch("/api/live/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ loopbackIndex: "default", upmixMode: "all_channel" }),
          });
          const d = await r.json();
          if (!r.ok || !d.ok && st) {
            st.textContent = d.error || "Nie udało się uruchomić kina 5.1.2.";
          }
        }
        refreshLiveStatus();
      } catch (err) {
        if (st) st.textContent = `Błąd: ${err.message}`;
      }
    });

    // Local MP3 / MP4 player
    const fileInput = $("musicFileInput");
    $("musicAddFilesBtn")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", () => {
      addLocalFiles(fileInput.files);
      fileInput.value = "";
    });

    const mediaEl = $("musicMediaEl");
    const seekEl = $("musicSeekBar");
    const timeEl = $("musicTimeLabel");
    const playBtn = $("musicPlayPauseBtn");

    playBtn?.addEventListener("click", () => {
      if (!mediaEl) return;
      if (currentIndex === -1 && playlist.length > 0) {
        playTrackAt(0);
        return;
      }
      ensureAudioGraph();
      startVuLoop();
      if (mediaEl.paused) mediaEl.play().catch(() => {});
      else mediaEl.pause();
    });

    $("musicPrevBtn")?.addEventListener("click", () => {
      if (playlist.length) playTrackAt((currentIndex - 1 + playlist.length) % playlist.length);
    });
    $("musicNextBtn")?.addEventListener("click", () => {
      if (playlist.length) playTrackAt((currentIndex + 1) % playlist.length);
    });

    mediaEl?.addEventListener("play", () => {
      if (playBtn) playBtn.textContent = "⏸ Pauza";
    });
    mediaEl?.addEventListener("pause", () => {
      if (playBtn) playBtn.textContent = "▶ Odtwórz";
    });
    mediaEl?.addEventListener("ended", () => {
      if (playlist.length > 1) playTrackAt((currentIndex + 1) % playlist.length);
    });
    mediaEl?.addEventListener("timeupdate", () => {
      if (!mediaEl) return;
      const dur = mediaEl.duration || 0;
      const cur = mediaEl.currentTime || 0;
      if (seekEl && dur > 0) seekEl.value = String(Math.round((cur / dur) * 1000));
      if (timeEl) timeEl.textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
    });

    seekEl?.addEventListener("input", () => {
      if (!mediaEl || !mediaEl.duration) return;
      mediaEl.currentTime = (Number(seekEl.value) / 1000) * mediaEl.duration;
    });

    $("musicVolSlider")?.addEventListener("input", (e) => {
      const v = Number(e.target.value) / 100;
      if (masterGain && audioCtx) masterGain.gain.setTargetAtTime(v, audioCtx.currentTime, 0.02);
      const lbl = $("musicVolVal");
      if (lbl) lbl.textContent = `${e.target.value}%`;
    });

    $("musicPresetSelect")?.addEventListener("change", (e) => {
      applyPreset(e.target.value);
    });

    $("musicAutoEqSelect")?.addEventListener("change", (e) => {
      applyAutoEq(e.target.value);
    });

    $("musicKaraokeBtn")?.addEventListener("click", () => {
      setKaraokeMode(!karaokeEnabled);
    });

    $("musicVizToggleBtn")?.addEventListener("click", () => {
      vizEnabled = !vizEnabled;
      const box = $("musicVizBox");
      const btn = $("musicVizToggleBtn");
      if (box) box.style.display = vizEnabled ? "block" : "none";
      if (btn) {
        btn.classList.toggle("primary", vizEnabled);
        btn.textContent = vizEnabled ? "✨ Ukryj Wizualizację 3D" : "✨ Wizualizacja 3D";
      }
      if (vizEnabled) startVuLoop();
    });

    $("musicVizFsBtn")?.addEventListener("click", () => {
      const cv = $("musicVizCanvas");
      if (cv && cv.requestFullscreen) cv.requestFullscreen().catch(() => {});
    });
  }

  function initMusicTab() {
    bindMusicUi();
    isMusicTabVisible = true;
    refreshLiveStatus();
    setMusicSubTab(activeMusicSubTab);
  }

  window.initMusicTab = initMusicTab;
  window.hideEmbeddedMusicBrowser = hideEmbeddedMusicBrowser;
})();
