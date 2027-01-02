/* MyAtmos 3D Studio Mixer — Multi-Object Spatial Audio Mixer (Top + Front Views + Stereo Spread) */

(function () {
  const COLORS = [
    "#60cdff", "#c586c0", "#4ec9b0", "#e5c07b",
    "#9cdcfe", "#f14c4c", "#4fc1ff", "#d19a66",
    "#89d185", "#d8a0df", "#569cd6", "#3dc9b0",
  ];

  const mixer = {
    roomW: 6.0,
    roomD: 6.0,
    roomH: 3.2,
    earY: 1.2,
    objects: [],
    selectedId: null,
    nextId: 1,
    demoCycle: 0,
    dragView: null, // "top" | "front" | null
    dragObjId: null,
    trail: [], // Live .myatmos 3D object motion trail
    smoothCentroid: { x: 0, y: 0.38, z: -0.25 },
    rafId: null,
  };

  const mEls = {
    tabMixerBtn: document.getElementById("tabMixerBtn"),
    mixerPanel: document.getElementById("mixerPanel"),
    fileInput: document.getElementById("mixerFileInput"),
    addDemoBtn: document.getElementById("mixerAddDemoBtn"),
    playAllBtn: document.getElementById("mixerPlayAllBtn"),
    stopAllBtn: document.getElementById("mixerStopAllBtn"),
    status: document.getElementById("mixerStatus"),
    roomW: document.getElementById("mxRoomW"),
    roomD: document.getElementById("mxRoomD"),
    roomH: document.getElementById("mxRoomH"),
    roomWVal: document.getElementById("mxRoomWVal"),
    roomDVal: document.getElementById("mxRoomDVal"),
    roomHVal: document.getElementById("mxRoomHVal"),
    topCanvas: document.getElementById("mixerTopCanvas"),
    frontCanvas: document.getElementById("mixerFrontCanvas"),
    inspector: document.getElementById("mixerInspector"),
    selTitle: document.getElementById("mxSelTitle"),
    selPlayBtn: document.getElementById("mxSelPlayBtn"),
    selLoopBtn: document.getElementById("mxSelLoopBtn"),
    selMuteBtn: document.getElementById("mxSelMuteBtn"),
    selSoloBtn: document.getElementById("mxSelSoloBtn"),
    selDeleteBtn: document.getElementById("mxSelDeleteBtn"),
    xSlider: document.getElementById("mxXSlider"),
    ySlider: document.getElementById("mxYSlider"),
    zSlider: document.getElementById("mxZSlider"),
    volSlider: document.getElementById("mxVolSlider"),
    spreadSlider: document.getElementById("mxSpreadSlider"),
    xVal: document.getElementById("mxXVal"),
    yVal: document.getElementById("mxYVal"),
    zVal: document.getElementById("mxZVal"),
    volVal: document.getElementById("mxVolVal"),
    spreadVal: document.getElementById("mxSpreadVal"),
    trackList: document.getElementById("mixerTrackList"),
  };

  // Redraw and start/stop 60fps live Atmos telemetry loop ONLY when legacy canvases exist
  function startLiveAnimLoop() {
    if (mixer.rafId || (!mEls.topCanvas && !mEls.frontCanvas)) return;
    const tick = () => {
      const page = document.getElementById("v2PageMixer");
      if (!page || !page.classList.contains("active-page")) {
        mixer.rafId = null;
        return;
      }
      drawMixerViews();
      mixer.rafId = requestAnimationFrame(tick);
    };
    mixer.rafId = requestAnimationFrame(tick);
  }

  document.querySelectorAll('[data-v2-tab="mixer"]').forEach((b) => {
    b.addEventListener("click", () => {
      setTimeout(() => {
        drawMixerViews();
        startLiveAnimLoop();
      }, 30);
    });
  });

  // Wire live .myatmos movie per-channel 5.1.2 sliders inside Mikser Kanałów 5.1.2
  function wireLiveMovieSliders() {
    const map = [
      ["mxLiveFL", "mxLiveFLVal", "FL"],
      ["mxLiveFR", "mxLiveFRVal", "FR"],
      ["mxLiveC", "mxLiveCVal", "C"],
      ["mxLiveLFE", "mxLiveLFEVal", "LFE"],
      ["mxLiveSL", "mxLiveSLVal", "SL"],
      ["mxLiveSR", "mxLiveSRVal", "SR"],
      ["mxLiveTopL", "mxLiveTopLVal", "TopL"],
      ["mxLiveTopR", "mxLiveTopRVal", "TopR"],
    ];
    const savedGains = typeof window.getAtmosChannelGains === "function" ? window.getAtmosChannelGains() : null;
    for (const [id, valId, ch] of map) {
      const sl = document.getElementById(id);
      const lbl = document.getElementById(valId);
      if (!sl) continue;
      if (savedGains && typeof savedGains[ch] === "number") {
        const pctInit = Math.round(savedGains[ch] * 100);
        sl.value = String(pctInit);
        if (lbl) lbl.textContent = `${pctInit}%`;
      }
      sl.addEventListener("input", () => {
        const pct = parseInt(sl.value, 10);
        if (lbl) lbl.textContent = `${pct}%`;
        if (typeof window.setAtmosChannelGain === "function") {
          window.setAtmosChannelGain(ch, pct / 100);
        }
      });
    }
    const resetBtn = document.getElementById("mxLiveResetBtn");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        for (const [id, valId, ch] of map) {
          const sl = document.getElementById(id);
          const lbl = document.getElementById(valId);
          if (sl) sl.value = "100";
          if (lbl) lbl.textContent = "100%";
          if (typeof window.setAtmosChannelGain === "function") window.setAtmosChannelGain(ch, 1.0);
        }
      });
    }
    const playMovieBtn = document.getElementById("mxLivePlayMovieBtn");
    if (playMovieBtn) {
      playMovieBtn.addEventListener("click", () => {
        const mainPlay = document.getElementById("playBtn");
        if (mainPlay && !mainPlay.disabled) mainPlay.click();
      });
    }
  }
  wireLiveMovieSliders();

  // Keep live movie title badge updated when viewing Mikser Kanałów 5.1.2
  function syncMixerMovieBadge() {
    const badge = document.getElementById("mxLiveMovieBadge");
    if (!badge) return;
    if (typeof window.getAtmosLiveTelemetry === "function") {
      const tel = window.getAtmosLiveTelemetry();
      if (tel && tel.loaded && tel.title) {
        badge.textContent = tel.active ? `Odtwarzanie: ${tel.title}` : `Załadowany: ${tel.title}`;
        return;
      }
    }
    badge.textContent = "Brak aktywnego filmu";
  }
  document.querySelectorAll('[data-v2-tab="mixer"]').forEach((b) => {
    b.addEventListener("click", () => setTimeout(syncMixerMovieBadge, 30));
  });
  setInterval(() => {
    const page = document.getElementById("v2PageMixer");
    if (page && page.classList.contains("active-page")) syncMixerMovieBadge();
  }, 1500);

  // 3D objects panel was removed — exit cleanly after wiring the 8 individual 5.1.2 channel sliders
  if (!mEls.mixerPanel || !mEls.topCanvas || !mEls.frontCanvas) {
    return;
  }

  // ------------------------------------------------------------
  // 1. 3D Audio Node Graph per Object (True Stereo with Spread!)
  // ------------------------------------------------------------
  function createObjectNodes(obj) {
    const ctx = ensureAudioContext();
    const gain = ctx.createGain();
    gain.gain.value = obj.volume;

    // Dynamic elevation EQ (Blauert overhead boost when above ear level, horizon notch when level)
    const elevEq = ctx.createBiquadFilter();
    elevEq.type = "peaking";
    elevEq.frequency.value = state.earProfile ? state.earProfile.topFreqHz : 8200;
    elevEq.Q.value = 1.4;
    elevEq.gain.value = 0;

    // Dynamic rear shadow lowpass (activates smoothly when z > 0 behind listener)
    const rearLp = ctx.createBiquadFilter();
    rearLp.type = "lowpass";
    rearLp.frequency.value = 18000;
    rearLp.Q.value = 0.7;

    const splitter = ctx.createChannelSplitter(2);

    const makePanner = () => {
      const p = ctx.createPanner();
      p.panningModel = "HRTF";
      p.distanceModel = "inverse";
      p.refDistance = 1.4;
      p.maxDistance = 25;
      p.rolloffFactor = 0.55;
      p.connect(state.spatialBus);
      return p;
    };

    const pannerL = makePanner();
    const pannerR = makePanner();

    gain.connect(elevEq);
    elevEq.connect(rearLp);
    rearLp.connect(splitter);
    splitter.connect(pannerL, 0);
    splitter.connect(pannerR, 1);

    obj.nodes = { gain, elevEq, rearLp, splitter, pannerL, pannerR };
    updateObjectAudio(obj);
  }

  function updateObjectAudio(obj) {
    if (!obj.nodes || !state.audioCtx) return;
    const ctx = state.audioCtx;
    const now = ctx.currentTime;
    const { gain, elevEq, rearLp, pannerL, pannerR } = obj.nodes;

    const anySolo = mixer.objects.some((o) => o.solo);
    const audible = !obj.muted && (!anySolo || obj.solo);
    gain.gain.setTargetAtTime(audible ? obj.volume : 0.0, now, 0.025);

    const relY = obj.y - mixer.earY;
    const halfSpread = obj.isStereo ? obj.spread * 0.5 : 0.0;

    // Left & Right stereo wings move together around (obj.x, relY, obj.z)
    pannerL.positionX.setTargetAtTime(obj.x - halfSpread, now, 0.025);
    pannerL.positionY.setTargetAtTime(relY, now, 0.025);
    pannerL.positionZ.setTargetAtTime(obj.z, now, 0.025);

    pannerR.positionX.setTargetAtTime(obj.x + halfSpread, now, 0.025);
    pannerR.positionY.setTargetAtTime(relY, now, 0.025);
    pannerR.positionZ.setTargetAtTime(obj.z, now, 0.025);

    // Elevation psychoacoustic cue: smooth boost above earY, subtle horizon notch near earY
    const elevNorm = Math.max(-1, Math.min(1, relY / 1.5));
    const eqGain = elevNorm > 0.15 ? elevNorm * 5.5 : -2.2 * (1 - Math.abs(elevNorm));
    elevEq.gain.setTargetAtTime(eqGain, now, 0.04);

    // Rear pinna shadow: smoothly damp highs when behind listener (z > 0)
    const rearFactor = Math.max(0, Math.min(1, obj.z / (mixer.roomD * 0.45)));
    const rearCut = 18000 - rearFactor * 12500; // down to ~5500 Hz directly behind
    rearLp.frequency.setTargetAtTime(rearCut, now, 0.04);
  }

  function updateAllObjectGains() {
    for (const o of mixer.objects) updateObjectAudio(o);
  }

  function startObjectPlayback(obj) {
    if (!obj.buffer && obj.synthKind != null) {
      const demo = createSyntheticDemoBuffer(obj.synthKind);
      obj.buffer = demo.buf;
      obj.isStereo = obj.buffer.numberOfChannels >= 2;
    }
    if (!obj.buffer) return;
    stopObjectPlayback(obj);
    const ctx = ensureAudioContext();
    if (!obj.nodes) createObjectNodes(obj);

    const src = ctx.createBufferSource();
    src.buffer = obj.buffer;
    src.loop = obj.loop;
    src.connect(obj.nodes.gain);
    src.onended = () => {
      if (obj.source === src) {
        obj.playing = false;
        obj.source = null;
        renderInspector();
        renderTrackList();
      }
    };
    src.start(0);
    obj.source = src;
    obj.playing = true;
    renderInspector();
    renderTrackList();
  }

  function stopObjectPlayback(obj) {
    if (obj.source) {
      try {
        obj.source.onended = null;
        obj.source.stop();
        obj.source.disconnect();
      } catch (_) {}
      obj.source = null;
    }
    obj.playing = false;
  }

  function removeObject(id) {
    const idx = mixer.objects.findIndex((o) => o.id === id);
    if (idx < 0) return;
    const obj = mixer.objects[idx];
    stopObjectPlayback(obj);
    if (obj.nodes) {
      try {
        obj.nodes.pannerL.disconnect();
        obj.nodes.pannerR.disconnect();
      } catch (_) {}
    }
    mixer.objects.splice(idx, 1);
    if (mixer.selectedId === id) {
      mixer.selectedId = mixer.objects.length ? mixer.objects[0].id : null;
    }
    updateAllObjectGains();
    renderInspector();
    renderTrackList();
    drawMixerViews();
  }

  function addObjectFromBuffer(name, audioBuffer, initPos) {
    const id = mixer.nextId++;
    const color = COLORS[(id - 1) % COLORS.length];
    const angle = ((id - 1) * 1.1) % (Math.PI * 2);
    const obj = {
      id,
      name,
      color,
      buffer: audioBuffer,
      isStereo: audioBuffer.numberOfChannels >= 2,
      x: initPos ? initPos.x : Number((Math.sin(angle) * 1.5).toFixed(2)),
      y: initPos ? initPos.y : Number((mixer.earY + (id % 3 === 0 ? 1.2 : 0.0)).toFixed(2)),
      z: initPos ? initPos.z : Number((-Math.cos(angle) * 1.5).toFixed(2)),
      volume: 0.9,
      spread: audioBuffer.numberOfChannels >= 2 ? 0.6 : 0.0,
      loop: true,
      muted: false,
      solo: false,
      playing: false,
      source: null,
      nodes: null,
    };
    clampObjectToRoom(obj);
    createObjectNodes(obj);
    mixer.objects.push(obj);
    mixer.selectedId = obj.id;
    startObjectPlayback(obj);
    renderInspector();
    renderTrackList();
    drawMixerViews();
    return obj;
  }

  function clampObjectToRoom(obj) {
    const halfW = mixer.roomW / 2;
    const halfD = mixer.roomD / 2;
    obj.x = Math.max(-halfW, Math.min(halfW, obj.x));
    obj.z = Math.max(-halfD, Math.min(halfD, obj.z));
    obj.y = Math.max(0, Math.min(mixer.roomH, obj.y));
  }

  function addStarterPlaceholderObject(name, synthKind, initPos) {
    const id = mixer.nextId++;
    const color = COLORS[(id - 1) % COLORS.length];
    const obj = {
      id,
      name,
      color,
      buffer: null,
      synthKind,
      isStereo: true,
      x: initPos.x,
      y: initPos.y,
      z: initPos.z,
      volume: 0.9,
      spread: 0.6,
      loop: true,
      muted: false,
      solo: false,
      playing: false,
      source: null,
      nodes: null,
    };
    clampObjectToRoom(obj);
    mixer.objects.push(obj);
    if (mixer.selectedId == null) mixer.selectedId = obj.id;
    return obj;
  }

  // ------------------------------------------------------------
  // 2. Upload Files & Built-in Demo Spatial Textures
  // ------------------------------------------------------------
  mEls.fileInput.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const ctx = ensureAudioContext();
    mEls.status.textContent = `Wczytywanie ${files.length} plik(ów)...`;

    let added = 0;
    for (const file of files) {
      try {
        const arrBuf = await file.arrayBuffer();
        const audioBuf = await ctx.decodeAudioData(arrBuf.slice(0));
        addObjectFromBuffer(file.name.replace(/\.[^.]+$/, ""), audioBuf);
        added++;
      } catch (err) {
        console.error(err);
        mEls.status.textContent = `Błąd odczytu pliku: ${file.name}`;
      }
    }
    if (added > 0) {
      mEls.status.textContent = `Dodano ${added} obiekt(ów) 3D. Chwyć punkt na siatce z góry lub z przodu i przesuwaj.`;
    }
    e.target.value = "";
  });

  function createSyntheticDemoBuffer(kind) {
    const ctx = ensureAudioContext();
    const sr = ctx.sampleRate;
    const dur = 4.0;
    const len = Math.floor(sr * dur);
    const buf = ctx.createBuffer(2, len, sr);
    const L = buf.getChannelData(0);
    const R = buf.getChannelData(1);

    if (kind === 0) {
      // Stereo Rain (great for overhead!)
      let b0L = 0, b1L = 0, b0R = 0, b1R = 0;
      for (let i = 0; i < len; i++) {
        const wL = Math.random() * 2 - 1;
        const wR = Math.random() * 2 - 1;
        b0L = 0.96 * b0L + wL * 0.08;
        b1L = 0.70 * b1L + wL * 0.25;
        b0R = 0.96 * b0R + wR * 0.08;
        b1R = 0.70 * b1R + wR * 0.25;
        L[i] = (b0L + b1L) * 0.45;
        R[i] = (b0R + b1R) * 0.45;
      }
      return { name: "Deszcz (Sufit 3D)", buf, pos: { x: 0.0, y: mixer.roomH - 0.3, z: -0.4 } };
    } else if (kind === 1) {
      // Pulsing Helicopter / Drone
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const rotor = 0.5 + 0.5 * Math.sin(2 * Math.PI * 10 * t);
        const s = rotor * (0.28 * Math.sin(2 * Math.PI * 130 * t) + 0.16 * Math.sin(2 * Math.PI * 390 * t) + 0.08 * (Math.random() * 2 - 1));
        L[i] = s;
        R[i] = s * 0.92;
      }
      return { name: "Helikopter (3D)", buf, pos: { x: 1.6, y: 2.3, z: -1.2 } };
    } else {
      // Warm Stereo Synth Pad
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = 0.7 + 0.3 * Math.sin(2 * Math.PI * 0.5 * t);
        L[i] = env * (0.22 * Math.sin(2 * Math.PI * 220 * t) + 0.15 * Math.sin(2 * Math.PI * 329.6 * t));
        R[i] = env * (0.22 * Math.sin(2 * Math.PI * 221 * t) + 0.15 * Math.sin(2 * Math.PI * 440 * t));
      }
      return { name: "Akord Stereo", buf, pos: { x: -1.5, y: 1.2, z: -1.4 } };
    }
  }

  mEls.addDemoBtn.addEventListener("click", () => {
    const demo = createSyntheticDemoBuffer(mixer.demoCycle % 3);
    mixer.demoCycle++;
    addObjectFromBuffer(demo.name, demo.buf, demo.pos);
    mEls.status.textContent = `Dodano „${demo.name}” — chwyć i przesuwaj punkt w obu widokach.`;
  });

  mEls.playAllBtn.addEventListener("click", () => {
    for (const o of mixer.objects) startObjectPlayback(o);
  });

  mEls.stopAllBtn.addEventListener("click", () => {
    for (const o of mixer.objects) stopObjectPlayback(o);
    renderInspector();
    renderTrackList();
  });

  // ------------------------------------------------------------
  // 3. Dual Interactive Canvases: TOP (X/Z) + FRONT (X/Y)
  // ------------------------------------------------------------
  const PAD = 30;

  function objToTopPx(obj, c) {
    const rw = c.width - PAD * 2;
    const rh = c.height - PAD * 2;
    const px = PAD + ((obj.x + mixer.roomW / 2) / mixer.roomW) * rw;
    const py = PAD + ((obj.z + mixer.roomD / 2) / mixer.roomD) * rh;
    return { px, py };
  }

  function objToFrontPx(obj, c) {
    const rw = c.width - PAD * 2;
    const rh = c.height - PAD * 2;
    const px = PAD + ((obj.x + mixer.roomW / 2) / mixer.roomW) * rw;
    // y=0 is floor (bottom), y=roomH is ceiling (top)
    const py = PAD + (1 - obj.y / mixer.roomH) * rh;
    return { px, py };
  }

  function drawGridAndPerspective(g, c, labelTop, labelBottom, labelLeft, labelRight) {
    const rw = c.width - PAD * 2;
    const rh = c.height - PAD * 2;
    g.clearRect(0, 0, c.width, c.height);

    // Fluent Dark Studio surface
    g.fillStyle = "#191919";
    g.fillRect(PAD, PAD, rw, rh);

    // Subtle architectural inner perspective box
    const inset = 22;
    g.strokeStyle = "rgba(255, 255, 255, 0.06)";
    g.lineWidth = 1;
    g.strokeRect(PAD + inset, PAD + inset, rw - inset * 2, rh - inset * 2);
    g.beginPath();
    g.moveTo(PAD, PAD); g.lineTo(PAD + inset, PAD + inset);
    g.moveTo(PAD + rw, PAD); g.lineTo(PAD + rw - inset, PAD + inset);
    g.moveTo(PAD, PAD + rh); g.lineTo(PAD + inset, PAD + rh - inset);
    g.moveTo(PAD + rw, PAD + rh); g.lineTo(PAD + rw - inset, PAD + rh - inset);
    g.stroke();

    // Grid lines
    g.strokeStyle = "rgba(255, 255, 255, 0.05)";
    for (let i = 1; i < 6; i++) {
      const x = PAD + (rw * i) / 6;
      const y = PAD + (rh * i) / 6;
      g.beginPath(); g.moveTo(x, PAD); g.lineTo(x, PAD + rh); g.stroke();
      g.beginPath(); g.moveTo(PAD, y); g.lineTo(PAD + rw, y); g.stroke();
    }

    // Outer room border (crisp hairline)
    g.strokeStyle = "#3f3f46";
    g.lineWidth = 1.5;
    g.strokeRect(PAD, PAD, rw, rh);

    // Axis labels
    g.fillStyle = "#9d9d9d";
    g.font = "600 10px 'Segoe UI Variable', 'Segoe UI', sans-serif";
    g.textAlign = "center";
    g.fillText(labelTop, PAD + rw / 2, PAD - 10);
    g.fillText(labelBottom, PAD + rw / 2, PAD + rh + 18);
    g.textAlign = "left";
    g.fillText(labelLeft, 8, PAD + rh / 2 + 3);
    g.textAlign = "right";
    g.fillText(labelRight, c.width - 8, PAD + rh / 2 + 3);
  }

  function drawLiveAtmosOverlay(tg, tc, fg, fc) {
    const tel = typeof window.getAtmosLiveTelemetry === "function" ? window.getAtmosLiveTelemetry() : null;
    const badge = document.getElementById("mxLiveMovieBadge");
    if (badge) {
      if (tel && tel.active) {
        badge.textContent = `LIVE 5.1.2 • ${tel.title || "Odtwarzacz"}`;
      } else if (tel && tel.loaded) {
        badge.textContent = `Wstrzymany • ${tel.title || "Załadowany film"}`;
      } else {
        badge.textContent = "Brak aktywnego filmu (wybierz .myatmos w Odtwarzaczu)";
      }
    }
    if (!tel) return;

    const rwT = tc.width - PAD * 2;
    const rhT = tc.height - PAD * 2;
    const rwF = fc.width - PAD * 2;
    const rhF = fc.height - PAD * 2;

    // 5.1.2 Speaker nodes (normalized room coords)
    const spks = [
      { id: "FL",   nx: 0.14, ny: 0.36, nz: 0.12, col: "#60cdff" },
      { id: "C",    nx: 0.50, ny: 0.36, nz: 0.08, col: "#60cdff" },
      { id: "FR",   nx: 0.86, ny: 0.36, nz: 0.12, col: "#60cdff" },
      { id: "SL",   nx: 0.14, ny: 0.36, nz: 0.88, col: "#9cdcfe" },
      { id: "SR",   nx: 0.86, ny: 0.36, nz: 0.88, col: "#9cdcfe" },
      { id: "TopL", nx: 0.22, ny: 0.92, nz: 0.48, col: "#c586c0" },
      { id: "TopR", nx: 0.78, ny: 0.92, nz: 0.48, col: "#c586c0" },
    ];

    // Draw LFE bass pulse on Top View front wall
    const lfeLvl = tel.levels.LFE || 0;
    if (lfeLvl > 0.04) {
      const lx = PAD + rwT * 0.5;
      const ly = PAD + rhT * 0.08;
      tg.strokeStyle = `rgba(96, 205, 255, ${(0.25 + lfeLvl * 0.55).toFixed(2)})`;
      tg.lineWidth = 2;
      tg.beginPath();
      tg.arc(lx, ly, 10 + lfeLvl * 20, 0, Math.PI * 2);
      tg.stroke();
    }

    // Draw all 7 directional speakers on BOTH Top and Front canvases with live level glow
    for (const s of spks) {
      const lvl = tel.levels[s.id] || 0;
      const tx = PAD + s.nx * rwT;
      const ty = PAD + s.nz * rhT;
      const fx = PAD + s.nx * rwF;
      const fy = PAD + (1 - s.ny) * rhF;

      for (const [g, x, y] of [[tg, tx, ty], [fg, fx, fy]]) {
        if (lvl > 0.03) {
          g.fillStyle = s.id.startsWith("Top")
            ? `rgba(197, 134, 192, ${(0.14 + lvl * 0.42).toFixed(2)})`
            : `rgba(96, 205, 255, ${(0.12 + lvl * 0.38).toFixed(2)})`;
          g.beginPath();
          g.arc(x, y, 7 + lvl * 16, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = lvl > 0.05 ? s.col : "#3f3f46";
        g.beginPath();
        g.arc(x, y, 4.5 + lvl * 3.5, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = lvl > 0.05 ? "#f3f3f3" : "#767676";
        g.font = "600 9px 'Cascadia Code', monospace";
        g.textAlign = "center";
        g.fillText(s.id, x, y - 8);
      }
    }

    // Live 3D Acoustic Energy Centroid ("Aktywny obiekt Atmos") with smooth motion trail
    if (tel.active && tel.centroid.energy > 0.03) {
      const a = 0.28;
      mixer.smoothCentroid.x += (tel.centroid.x - mixer.smoothCentroid.x) * a;
      mixer.smoothCentroid.y += (tel.centroid.y - mixer.smoothCentroid.y) * a;
      mixer.smoothCentroid.z += (tel.centroid.z - mixer.smoothCentroid.z) * a;
      mixer.trail.push({ ...mixer.smoothCentroid });
      if (mixer.trail.length > 22) mixer.trail.shift();

      // Draw fading motion trail on Top (X/Z) and Front (X/Y)
      for (let i = 0; i < mixer.trail.length; i++) {
        const pt = mixer.trail[i];
        const frac = (i + 1) / mixer.trail.length;
        const tx = PAD + ((pt.x + 1) * 0.5) * rwT;
        const ty = PAD + ((pt.z + 1) * 0.5) * rhT;
        const fx = PAD + ((pt.x + 1) * 0.5) * rwF;
        const fy = PAD + (1 - Math.max(0.05, Math.min(0.96, pt.y))) * rhF;
        const isHigh = pt.y > 0.62;
        const col = isHigh ? `rgba(197, 134, 192, ${(frac * 0.7).toFixed(2)})` : `rgba(96, 205, 255, ${(frac * 0.7).toFixed(2)})`;
        const rad = 2.5 + frac * 6.5;

        tg.fillStyle = col;
        tg.beginPath(); tg.arc(tx, ty, rad, 0, Math.PI * 2); tg.fill();
        fg.fillStyle = col;
        fg.beginPath(); fg.arc(fx, fy, rad, 0, Math.PI * 2); fg.fill();
      }

      // Bright core dot of live moving 3D sound object
      const cur = mixer.smoothCentroid;
      const ctxX = PAD + ((cur.x + 1) * 0.5) * rwT;
      const ctxY = PAD + ((cur.z + 1) * 0.5) * rhT;
      const cfxX = PAD + ((cur.x + 1) * 0.5) * rwF;
      const cfxY = PAD + (1 - Math.max(0.05, Math.min(0.96, cur.y))) * rhF;
      for (const [g, x, y] of [[tg, ctxX, ctxY], [fg, cfxX, cfxY]]) {
        g.fillStyle = "#ffffff";
        g.strokeStyle = cur.y > 0.62 ? "#c586c0" : "#60cdff";
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(x, y, 7.5, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
    } else if (!tel.active && mixer.trail.length) {
      mixer.trail.length = 0;
    }
  }

  function drawMixerViews() {
    // --- TOP VIEW (X / Z) ---
    const tc = mEls.topCanvas;
    const tg = tc.getContext("2d");
    drawGridAndPerspective(tg, tc, "PRZÓD (-Z)", "TYŁ (+Z)", "L", "P");

    // --- FRONT VIEW (X / Y) ---
    const fc = mEls.frontCanvas;
    const fg = fc.getContext("2d");
    drawGridAndPerspective(fg, fc, `SUFIT (${mixer.roomH.toFixed(1)} m)`, "PODŁOGA (0 m)", "L", "P");

    // Render live 5.1.2 .myatmos speaker activity & moving 3D acoustic object
    drawLiveAtmosOverlay(tg, tc, fg, fc);

    // Listener head in center (0, 0)
    const cx = PAD + (tc.width - PAD * 2) / 2;
    const cy = PAD + (tc.height - PAD * 2) / 2;
    tg.fillStyle = "#262626";
    tg.strokeStyle = "#4ec9b0";
    tg.lineWidth = 1.8;
    tg.beginPath();
    tg.arc(cx, cy, 13, 0, Math.PI * 2);
    tg.fill();
    tg.stroke();
    // Nose pointing forward (up)
    tg.fillStyle = "#4ec9b0";
    tg.beginPath();
    tg.moveTo(cx, cy - 19);
    tg.lineTo(cx - 5, cy - 12);
    tg.lineTo(cx + 5, cy - 12);
    tg.closePath();
    tg.fill();

    // Draw all objects on Top View
    for (const obj of mixer.objects) {
      const { px, py } = objToTopPx(obj, tc);
      const isSel = obj.id === mixer.selectedId;

      // Stereo spread wings
      if (obj.isStereo && obj.spread > 0.05) {
        const wingPx = (obj.spread * 0.5 / mixer.roomW) * (tc.width - PAD * 2);
        tg.strokeStyle = obj.color;
        tg.globalAlpha = isSel ? 0.85 : 0.35;
        tg.lineWidth = 2;
        tg.beginPath();
        tg.moveTo(px - wingPx, py);
        tg.lineTo(px + wingPx, py);
        tg.stroke();
        tg.beginPath();
        tg.arc(px - wingPx, py, 3, 0, Math.PI * 2);
        tg.arc(px + wingPx, py, 3, 0, Math.PI * 2);
        tg.fillStyle = obj.color;
        tg.fill();
        tg.globalAlpha = 1.0;
      }

      // Height indicator ring (clean dashed ring if elevated)
      const elev = Math.max(0, obj.y - mixer.earY);
      if (elev > 0.2) {
        tg.strokeStyle = "rgba(197, 134, 192, 0.75)";
        tg.lineWidth = 1.4;
        tg.setLineDash([3, 3]);
        tg.beginPath();
        tg.arc(px, py, 12 + elev * 3, 0, Math.PI * 2);
        tg.stroke();
        tg.setLineDash([]);
      }

      tg.fillStyle = obj.color;
      tg.beginPath();
      tg.arc(px, py, isSel ? 11 : 8, 0, Math.PI * 2);
      tg.fill();
      if (isSel) {
        tg.strokeStyle = "#ffffff";
        tg.lineWidth = 2.2;
        tg.stroke();
      }

      tg.fillStyle = "#f3f3f3";
      tg.font = isSel ? "600 11px 'Segoe UI Variable', sans-serif" : "10px 'Segoe UI Variable', sans-serif";
      tg.textAlign = "center";
      tg.fillText(obj.name.slice(0, 16), px, py - 15);
    }

    // Listener head silhouette at (0, earY) on Front View
    const fx = PAD + (fc.width - PAD * 2) / 2;
    const fy = PAD + (1 - mixer.earY / mixer.roomH) * (fc.height - PAD * 2);
    // Ear-level horizon dashed line
    fg.setLineDash([4, 4]);
    fg.strokeStyle = "rgba(78, 201, 176, 0.35)";
    fg.beginPath();
    fg.moveTo(PAD, fy);
    fg.lineTo(fc.width - PAD, fy);
    fg.stroke();
    fg.setLineDash([]);

    fg.fillStyle = "#262626";
    fg.strokeStyle = "#4ec9b0";
    fg.lineWidth = 1.8;
    fg.beginPath();
    fg.arc(fx, fy, 12, 0, Math.PI * 2);
    fg.fill();
    fg.stroke();
    fg.fillStyle = "#4ec9b0";
    fg.font = "600 9px 'Segoe UI Variable', sans-serif";
    fg.textAlign = "center";
    fg.fillText("USZY", fx, fy + 3);

    // Draw all objects on Front View
    for (const obj of mixer.objects) {
      const { px, py } = objToFrontPx(obj, fc);
      const isSel = obj.id === mixer.selectedId;

      // Stereo spread wings
      if (obj.isStereo && obj.spread > 0.05) {
        const wingPx = (obj.spread * 0.5 / mixer.roomW) * (fc.width - PAD * 2);
        fg.strokeStyle = obj.color;
        fg.globalAlpha = isSel ? 0.85 : 0.35;
        fg.lineWidth = 2;
        fg.beginPath();
        fg.moveTo(px - wingPx, py);
        fg.lineTo(px + wingPx, py);
        fg.stroke();
        fg.globalAlpha = 1.0;
      }

      fg.fillStyle = obj.color;
      fg.beginPath();
      fg.arc(px, py, isSel ? 11 : 8, 0, Math.PI * 2);
      fg.fill();
      if (isSel) {
        fg.strokeStyle = "#ffffff";
        fg.lineWidth = 2.2;
        fg.stroke();
      }

      fg.fillStyle = "#f3f3f3";
      fg.font = isSel ? "600 11px 'Segoe UI Variable', sans-serif" : "10px 'Segoe UI Variable', sans-serif";
      fg.textAlign = "center";
      fg.fillText(obj.name.slice(0, 16), px, py - 15);
    }
  }

  function pointerToCanvas(e, c) {
    const rect = c.getBoundingClientRect();
    return {
      cx: (e.clientX - rect.left) * (c.width / rect.width),
      cy: (e.clientY - rect.top) * (c.height / rect.height),
    };
  }

  function hitTestObject(view, cx, cy) {
    const c = view === "top" ? mEls.topCanvas : mEls.frontCanvas;
    let best = null;
    let bestDist = 34;
    for (const obj of mixer.objects) {
      const { px, py } = view === "top" ? objToTopPx(obj, c) : objToFrontPx(obj, c);
      const d = Math.hypot(cx - px, cy - py);
      if (d < bestDist) {
        bestDist = d;
        best = obj;
      }
    }
    return best;
  }

  function dragObjectTo(view, cx, cy) {
    const obj = mixer.objects.find((o) => o.id === mixer.dragObjId);
    if (!obj) return;
    const c = view === "top" ? mEls.topCanvas : mEls.frontCanvas;
    const rw = c.width - PAD * 2;
    const rh = c.height - PAD * 2;
    const nx = Math.max(0, Math.min(1, (cx - PAD) / rw));
    const ny = Math.max(0, Math.min(1, (cy - PAD) / rh));

    obj.x = Number(((nx - 0.5) * mixer.roomW).toFixed(2));
    if (view === "top") {
      obj.z = Number(((ny - 0.5) * mixer.roomD).toFixed(2));
    } else {
      obj.y = Number(((1 - ny) * mixer.roomH).toFixed(2));
    }
    clampObjectToRoom(obj);
    updateObjectAudio(obj);
    renderInspector();
    drawMixerViews();
  }

  function bindCanvasDrag(canvas, view) {
    canvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const { cx, cy } = pointerToCanvas(e, canvas);
      const hit = hitTestObject(view, cx, cy);
      if (hit) {
        mixer.selectedId = hit.id;
        mixer.dragView = view;
        mixer.dragObjId = hit.id;
        canvas.style.cursor = "grabbing";
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        renderInspector();
        renderTrackList();
        drawMixerViews();
      } else if (mixer.selectedId != null) {
        mixer.dragView = view;
        mixer.dragObjId = mixer.selectedId;
        canvas.style.cursor = "grabbing";
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        dragObjectTo(view, cx, cy);
      } else {
        // If user deleted all objects, clicking spawns a ready-to-drag spatial object immediately
        const obj = addStarterPlaceholderObject("Obiekt 3D", mixer.demoCycle++ % 3, { x: 0, y: 2.2, z: -1.0 });
        mixer.selectedId = obj.id;
        mixer.dragView = view;
        mixer.dragObjId = obj.id;
        canvas.style.cursor = "grabbing";
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        dragObjectTo(view, cx, cy);
        renderTrackList();
      }
    });
    canvas.addEventListener("pointermove", (e) => {
      if (mixer.dragView !== view || mixer.dragObjId == null) return;
      e.preventDefault();
      const { cx, cy } = pointerToCanvas(e, canvas);
      dragObjectTo(view, cx, cy);
    });
    const endDrag = () => {
      mixer.dragView = null;
      mixer.dragObjId = null;
      canvas.style.cursor = "grab";
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
  }

  bindCanvasDrag(mEls.topCanvas, "top");
  bindCanvasDrag(mEls.frontCanvas, "front");

  // ------------------------------------------------------------
  // 4. Inspector Sliders & Track List
  // ------------------------------------------------------------
  function getSelected() {
    return mixer.objects.find((o) => o.id === mixer.selectedId) || null;
  }

  function renderInspector() {
    const obj = getSelected();
    if (!obj) {
      mEls.inspector.style.display = "none";
      return;
    }
    mEls.inspector.style.display = "block";
    mEls.selTitle.innerHTML = `<span class="mx-dot-badge" style="background:${escapeHtml(obj.color)}; vertical-align:middle; margin-right:6px;"></span>${escapeHtml(obj.name)} ${obj.isStereo ? "(Stereo)" : "(Mono)"}`;

    mEls.selPlayBtn.textContent = obj.playing ? "Stop" : "Odtwórz";
    mEls.selLoopBtn.textContent = obj.loop ? "Pętla: WŁ" : "Pętla: WYŁ";
    mEls.selLoopBtn.classList.toggle("active", obj.loop);
    mEls.selMuteBtn.classList.toggle("active", obj.muted);
    mEls.selSoloBtn.classList.toggle("height-active", obj.solo);

    mEls.xSlider.min = (-mixer.roomW / 2).toFixed(2);
    mEls.xSlider.max = (mixer.roomW / 2).toFixed(2);
    mEls.xSlider.value = obj.x;
    mEls.xVal.textContent = `${obj.x >= 0 ? "+" : ""}${obj.x.toFixed(2)} m`;

    mEls.ySlider.min = "0";
    mEls.ySlider.max = mixer.roomH.toFixed(2);
    mEls.ySlider.value = obj.y;
    mEls.yVal.textContent = `${obj.y.toFixed(2)} m`;

    mEls.zSlider.min = (-mixer.roomD / 2).toFixed(2);
    mEls.zSlider.max = (mixer.roomD / 2).toFixed(2);
    mEls.zSlider.value = obj.z;
    mEls.zVal.textContent = `${obj.z >= 0 ? "+" : ""}${obj.z.toFixed(2)} m`;

    mEls.volSlider.value = Math.round(obj.volume * 100);
    mEls.volVal.textContent = `${Math.round(obj.volume * 100)}%`;

    mEls.spreadSlider.disabled = !obj.isStereo;
    mEls.spreadSlider.value = obj.spread;
    mEls.spreadVal.textContent = obj.isStereo ? `${obj.spread.toFixed(2)} m` : "Mono";
  }

  function renderTrackList() {
    if (!mixer.objects.length) {
      mEls.trackList.innerHTML = `<div class="hint" style="padding:10px;">Brak obiektów w pokoju. Kliknij na siatce lub użyj „Dodaj pliki audio...”.</div>`;
      return;
    }
    mEls.trackList.innerHTML = "";
    for (const obj of mixer.objects) {
      const row = document.createElement("div");
      row.className = "mx-track-row" + (obj.id === mixer.selectedId ? " selected" : "");
      row.innerHTML = `
        <div class="row" style="min-width:0;">
          <span class="mx-dot-badge" style="background:${escapeHtml(obj.color)};"></span>
          <div class="lib-meta">
            <div class="lib-title">${escapeHtml(obj.name)} ${obj.isStereo ? "• Stereo" : "• Mono"}</div>
            <div class="lib-sub">X:${obj.x.toFixed(1)}m • Y:${obj.y.toFixed(1)}m • Z:${obj.z.toFixed(1)}m • ${obj.playing ? "ODTWARZA" : "GOTOWY"}</div>
          </div>
        </div>
        <button class="play-mini">${obj.playing ? "Stop" : "Odtwórz"}</button>
      `;
      row.addEventListener("click", (e) => {
        if (e.target.classList.contains("play-mini")) return;
        mixer.selectedId = obj.id;
        renderInspector();
        renderTrackList();
        drawMixerViews();
      });
      row.querySelector(".play-mini").addEventListener("click", () => {
        if (obj.playing) stopObjectPlayback(obj);
        else startObjectPlayback(obj);
        renderInspector();
        renderTrackList();
      });
      mEls.trackList.appendChild(row);
    }
  }

  // Inspector slider events
  mEls.xSlider.addEventListener("input", () => {
    const obj = getSelected(); if (!obj) return;
    obj.x = parseFloat(mEls.xSlider.value);
    updateObjectAudio(obj); renderInspector(); drawMixerViews();
  });
  mEls.ySlider.addEventListener("input", () => {
    const obj = getSelected(); if (!obj) return;
    obj.y = parseFloat(mEls.ySlider.value);
    updateObjectAudio(obj); renderInspector(); drawMixerViews();
  });
  mEls.zSlider.addEventListener("input", () => {
    const obj = getSelected(); if (!obj) return;
    obj.z = parseFloat(mEls.zSlider.value);
    updateObjectAudio(obj); renderInspector(); drawMixerViews();
  });
  mEls.volSlider.addEventListener("input", () => {
    const obj = getSelected(); if (!obj) return;
    obj.volume = parseInt(mEls.volSlider.value, 10) / 100;
    updateObjectAudio(obj); renderInspector();
  });
  mEls.spreadSlider.addEventListener("input", () => {
    const obj = getSelected(); if (!obj) return;
    obj.spread = parseFloat(mEls.spreadSlider.value);
    updateObjectAudio(obj); renderInspector(); drawMixerViews();
  });

  mEls.selPlayBtn.addEventListener("click", () => {
    const obj = getSelected(); if (!obj) return;
    if (obj.playing) stopObjectPlayback(obj);
    else startObjectPlayback(obj);
    renderInspector(); renderTrackList();
  });
  mEls.selLoopBtn.addEventListener("click", () => {
    const obj = getSelected(); if (!obj) return;
    obj.loop = !obj.loop;
    if (obj.source) obj.source.loop = obj.loop;
    renderInspector();
  });
  mEls.selMuteBtn.addEventListener("click", () => {
    const obj = getSelected(); if (!obj) return;
    obj.muted = !obj.muted;
    updateAllObjectGains(); renderInspector();
  });
  mEls.selSoloBtn.addEventListener("click", () => {
    const obj = getSelected(); if (!obj) return;
    obj.solo = !obj.solo;
    updateAllObjectGains(); renderInspector();
  });
  mEls.selDeleteBtn.addEventListener("click", () => {
    const obj = getSelected(); if (!obj) return;
    removeObject(obj.id);
  });

  // Room dimension sliders
  function syncMixerRoomDims() {
    mixer.roomW = parseFloat(mEls.roomW.value);
    mixer.roomD = parseFloat(mEls.roomD.value);
    mixer.roomH = parseFloat(mEls.roomH.value);
    mEls.roomWVal.textContent = `${mixer.roomW.toFixed(1)} m`;
    mEls.roomDVal.textContent = `${mixer.roomD.toFixed(1)} m`;
    mEls.roomHVal.textContent = `${mixer.roomH.toFixed(1)} m`;
    for (const o of mixer.objects) {
      clampObjectToRoom(o);
      updateObjectAudio(o);
    }
    renderInspector();
    drawMixerViews();
  }

  [mEls.roomW, mEls.roomD, mEls.roomH].forEach((s) => s.addEventListener("input", syncMixerRoomDims));

  // Pre-populate 2 ready-to-drag spatial objects (silent until Play is clicked)
  addStarterPlaceholderObject("Deszcz (Sufit 3D)", 0, { x: -0.6, y: 2.7, z: -0.5 });
  addStarterPlaceholderObject("Helikopter (3D)", 1, { x: 1.5, y: 2.1, z: -1.1 });
  mixer.demoCycle = 2;

  renderInspector();
  renderTrackList();
  drawMixerViews();
})();
