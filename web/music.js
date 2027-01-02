/* AntSonic 3D — Wbudowana Przeglądarka (Spotify / YouTube Music / YouTube)
 * + Rozkładanie muzyki na 4 instrumenty na żywo (Wokal, Perkusja, Bas, Instrumenty)
 * + Silnik Przestrzenny 5.1.2 HRTF + Odtwarzanie w tle na Androidzie (zgaszony ekran) */

(function () {
  const $ = (id) => document.getElementById(id);

  const SERVICES = {
    spotify: { name: "Spotify",       url: "https://open.spotify.com",  mobileUrl: "https://open.spotify.com" },
    ytmusic: { name: "YouTube Music", url: "https://music.youtube.com", mobileUrl: "https://music.youtube.com" },
    youtube: { name: "YouTube",       url: "https://www.youtube.com",   mobileUrl: "https://m.youtube.com" },
    netflix: { name: "Netflix",       url: "https://www.netflix.com",   mobileUrl: "https://www.netflix.com", desktopOnly: true },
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

  const STORAGE_KEY = "antsonic_spatial_stems_v1";

  function loadSavedSpatialState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        let mode = parsed.mode || "audio_8d";
        if (mode === "orbit_360") mode = "audio_8d";
        if (!parsed.v39Migrated && mode === "atmos_512") mode = "audio_8d";
        return {
          v39Migrated: true,
          enabled: parsed.enabled !== false,
          mode,
          bgPlayback: parsed.bgPlayback !== false,
          distanceM: Math.max(1.0, Math.min(4.5, Number(parsed.distanceM) || 2.8)),
          activeService: parsed.activeService || "spotify",
          activeSubTab: parsed.activeSubTab || "browser",
          volume: Math.max(0, Math.min(150, Number.isFinite(Number(parsed.volume)) ? Number(parsed.volume) : 85)),
          stems: {
            vocals: clampStem(parsed.stems?.vocals ?? 1.0),
            drums: clampStem(parsed.stems?.drums ?? 1.0),
            bass: clampStem(parsed.stems?.bass ?? 1.0),
            instruments: clampStem(parsed.stems?.instruments ?? 1.0),
          },
        };
      }
    } catch (_) {}
    return {
      v39Migrated: true,
      enabled: true,
      mode: "audio_8d",
      bgPlayback: true,
      distanceM: 2.8,
      activeService: "spotify",
      activeSubTab: "browser",
      volume: 85,
      stems: { vocals: 1.0, drums: 1.0, bass: 1.0, instruments: 1.0 },
    };
  }

  function clampStem(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1.0;
    return Math.max(0, Math.min(2.0, n));
  }

  const spatialState = loadSavedSpatialState();
  const mutedStems = { vocals: false, drums: false, bass: false, instruments: false };
  let soloStem = null;

  function loadEarProfileSafe() {
    try {
      const raw = localStorage.getItem("myatmos_ear_profile");
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return null;
  }
  let earProfile = loadEarProfileSafe();

  function saveSpatialState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(spatialState));
    } catch (_) {}
  }

  let musicBound = false;
  let activeService = SERVICES[spatialState.activeService] ? spatialState.activeService : "spotify";
  let activeMusicSubTab = spatialState.activeSubTab === "local" ? "local" : "browser";
  let isMusicTabVisible = false;
  let stemsDrawerOpen = false;

  // Web Audio graph state (Local MP3/MP4 True 8D Audio 360° + 4-Stem Live Instrument Separator + 5.1.2 BRIR)
  let audioCtx = null;
  let mediaSrc = null;
  let masterGain = null;
  let masterAnalyser = null;
  let dryBypassGain = null;
  let bus8dGain = null;
  let wetSpatialGain = null;
  let reverbWetGain = null;
  let hallWet8dGain = null;
  let eqNodes = [];
  let stemGains = {};
  let stemAnalysers = {};
  let chAnalysers = {};
  let spatialPanners = {};
  let pinnaNodes = {};
  let nodes8d = {};
  let karaokeEnabled = false;
  let vizEnabled = false;
  let playlist = [];
  let currentIndex = -1;
  let vuRaf = null;
  let orbitTimer = null;
  let orbitAngle = 0;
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

  function hasAndroidEmbedBridge() {
    return !!(window.MyAtmosAndroid && typeof window.MyAtmosAndroid.embedBrowserShow === "function");
  }

  function getEffectiveStemLevel(key) {
    if (key === "vocals" && karaokeEnabled) return 0.0;
    if (soloStem) return soloStem === key ? spatialState.stems[key] : 0.0;
    if (mutedStems[key]) return 0.0;
    return spatialState.stems[key];
  }

  function buildSpatialPayload() {
    const ep = earProfile || loadEarProfileSafe() || {};
    const mode = spatialState.mode || "audio_8d";
    return {
      enabled: !!spatialState.enabled,
      mode,
      vocals: getEffectiveStemLevel("vocals"),
      drums: getEffectiveStemLevel("drums"),
      bass: getEffectiveStemLevel("bass"),
      instruments: getEffectiveStemLevel("instruments"),
      spatialWidth: mode === "concert" ? 1.15 : ((mode === "audio_8d" || mode === "orbit_360") ? 1.25 : 1.0),
      reverbMix: mode === "concert" ? 0.55 : (mode === "club" ? 0.18 : (mode === "audio_8d" ? 0.45 : 0.35)),
      distanceM: Math.max(1.0, Math.min(4.5, Number(spatialState.distanceM) || 2.8)),
      earProfile: {
        topFreqHz: Number(ep.topFreqHz) || 8200,
        topGainDb: Number(ep.topGainDb) || 4.4,
        horizonNotchHz: Number(ep.horizonNotchHz) || 7400,
        horizonNotchDb: Number(ep.horizonNotchDb) || -3.0,
        pinnaNotch2Hz: Number(ep.pinnaNotch2Hz) || 10600,
        rearDampHz: Number(ep.rearDampHz) || 3800,
        earAsymHz: Number(ep.earAsymHz) || 0,
        conchaDepthMm: Number(ep.conchaDepthMm) || 14.2,
        itdMs: Number(ep.itdMs) || 0.63,
      },
    };
  }

  function pushSpatialConfigToAndroidAndGraph() {
    const payload = buildSpatialPayload();
    saveSpatialState();

    // 1. Push to Android Native DSP (Spotify Widevine DRM) + injected YouTube 4-stem HRTF DSP
    if (hasAndroidEmbedBridge() && typeof window.MyAtmosAndroid.setSpatialConfig === "function") {
      try {
        window.MyAtmosAndroid.setSpatialConfig(JSON.stringify(payload));
      } catch (_) {}
    }

    // 2. Push to local Web Audio 4-stem HRTF graph (MP3 / MP4)
    applySpatialToLocalGraph(payload);
    syncSpatialUiControls();
  }

  function syncSpatialUiControls() {
    const tBtn = $("musicSpatialToggleBtn");
    if (tBtn) {
      const on = spatialState.enabled && spatialState.mode !== "stereo";
      tBtn.classList.toggle("primary", on);
      tBtn.textContent = on ? "3D: WŁ" : "3D: WYŁ";
    }
    const bgBtn = $("musicBgPlayToggleBtn");
    if (bgBtn) {
      bgBtn.classList.toggle("primary", !!spatialState.bgPlayback);
      bgBtn.textContent = spatialState.bgPlayback ? "W tle: WŁ" : "W tle: WYŁ";
    }
    const modeSel = $("musicSpatialModeSelect");
    if (modeSel && modeSel.value !== spatialState.mode) modeSel.value = spatialState.mode;
    const localSel = $("musicPresetSelect");
    if (localSel && localSel.value !== spatialState.mode) localSel.value = spatialState.mode;

    const pairs = [
      ["vocals", "stemVocalSlider", "stemVocalVal", "localStemVocalSlider", "localStemVocalVal"],
      ["drums", "stemDrumsSlider", "stemDrumsVal", "localStemDrumsSlider", "localStemDrumsVal"],
      ["bass", "stemBassSlider", "stemBassVal", "localStemBassSlider", "localStemBassVal"],
      ["instruments", "stemInstrSlider", "stemInstrVal", "localStemInstrSlider", "localStemInstrVal"],
    ];
    pairs.forEach(([k, s1, v1, s2, v2]) => {
      const pct = Math.round(spatialState.stems[k] * 100);
      const el1 = $(s1); if (el1 && Number(el1.value) !== pct) el1.value = String(pct);
      const lbl1 = $(v1); if (lbl1) lbl1.textContent = `${pct}%`;
      const el2 = $(s2); if (el2 && Number(el2.value) !== pct) el2.value = String(pct);
      const lbl2 = $(v2); if (lbl2) lbl2.textContent = `${pct}%`;
    });

    const distVal = Math.max(1.0, Math.min(4.5, Number(spatialState.distanceM) || 2.8));
    const dStr = `${distVal.toFixed(1)} m`;
    const ds1 = $("musicDistanceSlider"); if (ds1 && Math.abs(Number(ds1.value) - distVal) > 0.01) ds1.value = distVal.toFixed(1);
    const dv1 = $("musicDistanceVal"); if (dv1) dv1.textContent = dStr;
    const ds2 = $("localDistanceSlider"); if (ds2 && Math.abs(Number(ds2.value) - distVal) > 0.01) ds2.value = distVal.toFixed(1);
    const dv2 = $("localDistanceVal"); if (dv2) dv2.textContent = dStr;

    document.querySelectorAll("[data-stem-mute]").forEach((btn) => {
      btn.classList.toggle("is-muted", !!mutedStems[btn.dataset.stemMute]);
    });
    document.querySelectorAll("[data-stem-solo]").forEach((btn) => {
      btn.classList.toggle("is-solo", soloStem === btn.dataset.stemSolo);
    });

    // Gray out 4-stem sliders & distance slider when 3D is OFF / Stereo!
    const is3dOn = spatialState.enabled && spatialState.mode !== "stereo";
    const lockMsg = "Włącz 3D (lub zmień tryb ze Stereo), aby regulować stemy i odległość";
    ["stemVocalSlider", "stemDrumsSlider", "stemBassSlider", "stemInstrSlider", "musicDistanceSlider",
     "localStemVocalSlider", "localStemDrumsSlider", "localStemBassSlider", "localStemInstrSlider", "localDistanceSlider"
    ].forEach((sid) => {
      const el = $(sid);
      if (!el) return;
      el.disabled = !is3dOn;
      el.closest(".stem-card, .stem-distance-row")?.classList.toggle("feature-locked", !is3dOn);
      if (!is3dOn) el.setAttribute("title", lockMsg);
    });

    updateAndroidStatusBadge();
  }

  function updateAndroidStatusBadge(extraInfo) {
    const badge = $("musicSpatialEngineBadge");
    const liveBadge = $("musicLive512Badge");
    const on = spatialState.enabled && spatialState.mode !== "stereo";
    const is8d = spatialState.mode === "audio_8d" || spatialState.mode === "orbit_360";
    const is71 = spatialState.mode === "virtual_71";
    if (hasAndroidEmbedBridge()) {
      let info = extraInfo;
      if (!info && typeof window.MyAtmosAndroid.getSpatialStatus === "function") {
        try { info = JSON.parse(window.MyAtmosAndroid.getSpatialStatus()); } catch (_) {}
      }
      const dm = info && info.dspMode;
      let engineTxt = "Stereo (Wył.)";
      if (on) {
        if (dm === "webaudio_71_hrtf" || dm === "webaudio_8d_hrtf" || dm === "webaudio_4stem_hrtf") {
          engineTxt = is8d ? "8D HRTF 360° (Aktywny)" : (is71 ? "7.1.2 Virtual Surround (Aktywny)" : "5.1.2 HRTF 3D (Aktywny)");
        } else if (dm === "webaudio_waiting") {
          engineTxt = is8d ? "8D HRTF (Dotknij odtwarzacz)" : (is71 ? "7.1.2 HRTF (Dotknij odtwarzacz)" : "5.1.2 HRTF (Dotknij odtwarzacz)");
        } else if (dm === "native_drm") {
          engineTxt = "Spotify DRM (Android DSP)";
        } else {
          engineTxt = "Android 3D Spatial DSP";
        }
      }
      if (badge) badge.textContent = `Silnik: ${engineTxt}`;
      if (liveBadge) {
        const modeTag = is8d ? "8D 360°: WŁ" : (is71 ? "7.1.2: WŁ" : "3D: WŁ");
        liveBadge.textContent = on
          ? (spatialState.bgPlayback ? `${modeTag} • W tle: WŁ` : modeTag)
          : "3D: Stereo";
      }
      const batBtn = $("musicBatteryOptBtn");
      if (batBtn && info && info.batteryExempt) {
        batBtn.textContent = "Bateria: OK";
        batBtn.classList.remove("primary");
      }
    } else if (badge) {
      badge.textContent = !on ? "Silnik: Stereo" : (is8d ? "Silnik: 8D Audio 360° HRTF" : (is71 ? "Silnik: 7.1.2 Virtual Surround" : "Silnik: 5.1.2 BRIR + 4 Stemy"));
    }
  }

  function getViewportClipRect() {
    const vp = $("musicBrowserViewport");
    if (!vp) return null;
    const r = vp.getBoundingClientRect();
    if (r.width < 100 || r.height < 100) return null;
    return {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      dpr: window.devicePixelRatio || 1,
      vw: window.innerWidth || document.documentElement.clientWidth || 0,
      vh: window.innerHeight || document.documentElement.clientHeight || 0,
    };
  }

  async function ensureHardware512Active() {
    if (hasAndroidEmbedBridge()) return;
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
    if (hasAndroidEmbedBridge() && SERVICES[activeService]?.desktopOnly) {
      activeService = "spotify";
    }
    spatialState.activeService = activeService;
    saveSpatialState();
    const svc = SERVICES[activeService];

    document.querySelectorAll("[data-music-svc]").forEach((btn) => {
      btn.classList.toggle("primary", btn.dataset.musicSvc === activeService);
    });

    const st = $("musicBrowserStatus");
    const ph = $("musicBrowserPlaceholder");

    // 1. Android APK native BackgroundAudioWebView (Spotify / YouTube Music / YouTube + Screen-Off + Spatial DSP!)
    if (hasAndroidEmbedBridge()) {
      const rect = getViewportClipRect();
      if (!rect) return;
      const targetUrl = svc.mobileUrl || svc.url;
      if (ph) ph.textContent = `Otwarto ${svc.name} (logowanie zapisane, dźwięk przestrzenny 3D aktywny w tle)`;
      try {
        window.MyAtmosAndroid.embedBrowserShow(
          activeService,
          targetUrl,
          rect.left,
          rect.top,
          rect.width,
          rect.height,
          rect.dpr,
          rect.vw,
          rect.vh
        );
        if (typeof window.MyAtmosAndroid.setBackgroundPlayback === "function") {
          window.MyAtmosAndroid.setBackgroundPlayback(!!spatialState.bgPlayback);
        }
        pushSpatialConfigToAndroidAndGraph();
        if (st) {
          st.textContent = activeService === "spotify"
            ? "Spotify aktywne — zaloguj się raz, puść muzykę i możesz zgasić ekran. Dźwięk leci przestrzennie z 4-pasmowym miksem instrumentów."
            : `${svc.name} aktywne — rozkład na 4 instrumenty HRTF 3D na żywo i odtwarzanie przy zgaszonym ekranie są włączone.`;
        }
      } catch (err) {
        if (st) st.textContent = `Błąd wbudowanego widoku Androida: ${err.message || err}`;
      }
      return;
    }

    // 2. Windows PC Desktop pywebview WebView2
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
        if (st) {
          st.textContent = activeService === "netflix"
            ? "Netflix aktywny w oknie Edge WebView2 (PlayReady) — ustaw w Windows wyjście 5.1/7.1 i włącz Live WASAPI Loopback, aby słuchać w 5.1.2 / 7.1."
            : `${svc.name} aktywne w oknie aplikacji — zaloguj się raz, wybieraj piosenki, a dźwięk poleci na wszystkie 8 kanałów.`;
        }
        ensureHardware512Active();
      } catch (err) {
        if (st) st.textContent = `Błąd wbudowanego okna: ${err.message || err}`;
      }
      return;
    }

    // 3. External desktop browser fallback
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
            title: `AntSonic — ${svc.name} (5.1.2)`,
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
    if (!isMusicTabVisible || activeMusicSubTab !== "browser") return;
    const rect = getViewportClipRect();
    if (!rect) return;
    if (hasAndroidEmbedBridge()) {
      try {
        window.MyAtmosAndroid.embedBrowserBounds(
          rect.left,
          rect.top,
          rect.width,
          rect.height,
          rect.dpr,
          rect.vw,
          rect.vh
        );
      } catch (_) {}
      return;
    }
    if (hasNativeEmbedBridge()) {
      window.pywebview.api.embed_browser_bounds(
        rect.left,
        rect.top,
        rect.width,
        rect.height,
        rect.dpr
      ).catch(() => {});
    }
  }

  function scheduleSyncBounds(delayMs = 80) {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(syncEmbeddedBounds, delayMs);
  }

  function setMusicSubTab(sub) {
    activeMusicSubTab = sub === "local" ? "local" : "browser";
    spatialState.activeSubTab = activeMusicSubTab;
    saveSpatialState();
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
      setTimeout(() => showEmbeddedService(activeService, false), 70);
    } else {
      if (hasAndroidEmbedBridge()) {
        try { window.MyAtmosAndroid.embedBrowserHide(); } catch (_) {}
      } else if (hasNativeEmbedBridge()) {
        window.pywebview.api.embed_browser_hide().catch(() => {});
      }
      if (currentIndex >= 0) startVuLoop();
    }
  }

  function hideEmbeddedMusicBrowser() {
    isMusicTabVisible = false;
    document.body.classList.remove("music-browser-active");
    if (vuRaf) {
      cancelAnimationFrame(vuRaf);
      vuRaf = null;
    }
    if (hasAndroidEmbedBridge()) {
      try { window.MyAtmosAndroid.embedBrowserHide(); } catch (_) {}
    } else if (hasNativeEmbedBridge()) {
      window.pywebview.api.embed_browser_hide().catch(() => {});
    }
  }

  // ---- Local MP3 / MP4 True 8D Audio 360° + 5.1.2 Cinema Matrix + Image-Source 3D BRIR Engine ----
  let lastLocalBrirKey = "";
  let brirConvolverNode = null;

  function buildLushHallImpulse(ctx, seconds = 2.15, decay = 2.45) {
    const sr = ctx.sampleRate;
    const len = Math.max(8192, Math.floor(sr * seconds));
    const buf = ctx.createBuffer(2, len, sr);
    const outL = buf.getChannelData(0);
    const outR = buf.getChannelData(1);
    const preDelay = Math.floor(sr * 0.032); // 32ms pre-delay keeps vocals crisp!

    const early = [
      [0.009, 0.36, 0.14], [0.013, 0.12, 0.38], [0.018, -0.32, 0.22],
      [0.023, 0.24, -0.30], [0.028, -0.26, -0.18], [0.034, 0.20, 0.26],
    ];
    for (let e = 0; e < early.length; e++) {
      const idx = Math.floor(sr * early[e][0]);
      if (idx + 1 < len) {
        outL[idx] += early[e][1] * 0.5; outL[idx + 1] += early[e][1] * 0.25;
        outR[idx] += early[e][2] * 0.5; outR[idx + 1] += early[e][2] * 0.25;
      }
    }

    let sL = 2463534242, sR = 123456789;
    let lpL1 = 0, lpL2 = 0, lpR1 = 0, lpR2 = 0;
    let hpL = 0, hpR = 0;
    for (let i = preDelay; i < len; i++) {
      sL ^= sL << 13; sL ^= sL >>> 17; sL ^= sL << 5;
      sR ^= sR << 13; sR ^= sR >>> 17; sR ^= sR << 5;
      const nL = ((sL >>> 0) / 2147483648.0) - 1.0;
      const nR = ((sR >>> 0) / 2147483648.0) - 1.0;
      const prog = (i - preDelay) / Math.max(1, len - preDelay);
      const fadeIn = Math.min(1, (i - preDelay) / (sr * 0.025));
      const env = fadeIn * Math.pow(1 - prog, decay) * 0.62;
      const aLp = 0.28 * (1 - 0.55 * prog);
      lpL1 += aLp * (nL * env - lpL1); lpL2 += aLp * (lpL1 - lpL2);
      lpR1 += aLp * (nR * env - lpR1); lpR2 += aLp * (lpR1 - lpR2);
      hpL += 0.028 * (lpL2 - hpL);
      hpR += 0.028 * (lpR2 - hpR);
      outL[i] += (lpL2 - hpL);
      outR[i] += (lpR2 - hpR);
    }

    let peak = 0.001;
    for (let i = 0; i < len; i++) {
      const m = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
      if (m > peak) peak = m;
    }
    const norm = 0.72 / peak;
    for (let i = 0; i < len; i++) { outL[i] *= norm; outR[i] *= norm; }
    return buf;
  }

  function makePanner(ctx, pos) {
    const p = ctx.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "inverse";
    p.refDistance = 1.6;
    p.rolloffFactor = 0.35;
    p.positionX.value = pos[0];
    p.positionY.value = pos[1];
    p.positionZ.value = pos[2];
    return p;
  }

  function makeAnalyser(ctx) {
    const a = ctx.createAnalyser();
    a.fftSize = 256;
    a.smoothingTimeConstant = 0.72;
    return a;
  }

  function ensureAudioGraph() {
    const mediaEl = $("musicMediaEl");
    if (!mediaEl) return;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
      mediaSrc = audioCtx.createMediaElementSource(mediaEl);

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
      limiter.threshold.value = -0.8;
      limiter.knee.value = 12.0;
      limiter.ratio.value = 3.2;
      limiter.attack.value = 0.008;
      limiter.release.value = 0.16;

      let chain = masterGain;
      eqNodes.forEach((f) => { chain.connect(f); chain = f; });
      chain.connect(masterAnalyser);
      masterAnalyser.connect(limiter);
      limiter.connect(audioCtx.destination);

      // Stereo bypass bus + Engine A (True 8D 360°) + Engine B (5.1.2 BRIR)
      dryBypassGain = audioCtx.createGain();
      bus8dGain = audioCtx.createGain();
      wetSpatialGain = audioCtx.createGain();
      mediaSrc.connect(dryBypassGain);
      dryBypassGain.connect(masterGain);
      bus8dGain.connect(masterGain);
      wetSpatialGain.connect(masterGain);

      // ================================================================
      // ENGINE A: TRUE YOUTUBE 8D AUDIO 360° + LUSH HALL (ZERO comb-filter!)
      // ================================================================
      const trim8d = audioCtx.createGain(); trim8d.gain.value = 0.78;
      mediaSrc.connect(trim8d);

      const subLp8d = audioCtx.createBiquadFilter(); subLp8d.type = "lowpass"; subLp8d.frequency.value = 120;
      const subGain8d = audioCtx.createGain(); subGain8d.gain.value = 0.95;
      trim8d.connect(subLp8d); subLp8d.connect(subGain8d); subGain8d.connect(bus8dGain);

      const hiHp8d = audioCtx.createBiquadFilter(); hiHp8d.type = "highpass"; hiHp8d.frequency.value = 120;
      const rearShade8d = audioCtx.createBiquadFilter(); rearShade8d.type = "lowpass"; rearShade8d.frequency.value = 18000;
      const split8d = audioCtx.createChannelSplitter(2);
      trim8d.connect(hiHp8d); hiHp8d.connect(rearShade8d); rearShade8d.connect(split8d);

      const pan8dL = makePanner(audioCtx, [-2.5, 0.2, -1.5]);
      const pan8dR = makePanner(audioCtx, [ 2.5, 0.2, -1.5]);
      split8d.connect(pan8dL, 0);
      split8d.connect(pan8dR, 1);

      const hallConvolver8d = audioCtx.createConvolver();
      hallConvolver8d.buffer = buildLushHallImpulse(audioCtx, 2.15, 2.45);
      hallWet8dGain = audioCtx.createGain(); hallWet8dGain.gain.value = 0.48;
      const sendHall8d = audioCtx.createGain(); sendHall8d.gain.value = 0.56;
      pan8dL.connect(bus8dGain);
      pan8dR.connect(bus8dGain);
      pan8dL.connect(sendHall8d);
      pan8dR.connect(sendHall8d);
      sendHall8d.connect(hallConvolver8d);
      hallConvolver8d.connect(hallWet8dGain);
      hallWet8dGain.connect(bus8dGain);

      nodes8d = { subGain8d, rearShade8d, pan8dL, pan8dR, sendHall8d };

      // ================================================================
      // ENGINE B: STATIC STUDIO 5.1.2 / CONCERT / CLUB + TRUE BRIR
      // ================================================================
      const inputTrim = audioCtx.createGain();
      inputTrim.gain.value = 0.68;
      const splitter = audioCtx.createChannelSplitter(2);
      mediaSrc.connect(inputTrim);
      inputTrim.connect(splitter);

      // Front FL / FR: pure uncolored stereo core (zero comb-filtering, zero robotic voice!)
      const flGain = audioCtx.createGain(); flGain.gain.value = 0.78;
      const frGain = audioCtx.createGain(); frGain.gain.value = 0.78;
      const flNotch = audioCtx.createBiquadFilter(); flNotch.type = "peaking"; flNotch.frequency.value = 7400; flNotch.Q.value = 2.2; flNotch.gain.value = -2.2;
      const frNotch = audioCtx.createBiquadFilter(); frNotch.type = "peaking"; frNotch.frequency.value = 7400; frNotch.Q.value = 2.2; frNotch.gain.value = -2.2;
      const anFL = makeAnalyser(audioCtx);
      const anFR = makeAnalyser(audioCtx);
      const panFL = makePanner(audioCtx, [-2.2, -0.2, -2.8]);
      const panFR = makePanner(audioCtx, [ 2.2, -0.2, -2.8]);
      splitter.connect(flGain, 0); flGain.connect(flNotch); flNotch.connect(anFL); anFL.connect(panFL);
      splitter.connect(frGain, 1); frGain.connect(frNotch); frNotch.connect(anFR); anFR.connect(panFR);

      // Clean Mid & Side Matrix
      const midSum = audioCtx.createGain(); midSum.gain.value = 0.5;
      splitter.connect(midSum, 0); splitter.connect(midSum, 1);

      const halfL = audioCtx.createGain(); halfL.gain.value = 0.5;
      const invR = audioCtx.createGain(); invR.gain.value = -0.5;
      splitter.connect(halfL, 0); splitter.connect(invR, 1);
      const sideSum = audioCtx.createGain();
      halfL.connect(sideSum); invR.connect(sideSum);

      // Center C (Natural Vocals — 0 ms delay)
      const vocalGain = audioCtx.createGain(); vocalGain.gain.value = 0.55;
      const vocalAn = makeAnalyser(audioCtx);
      const panC = makePanner(audioCtx, [0.0, -0.1, -2.8]);
      midSum.connect(vocalGain); vocalGain.connect(vocalAn); vocalAn.connect(panC);

      // LFE Subwoofer (< 135 Hz)
      const lfeLp = audioCtx.createBiquadFilter(); lfeLp.type = "lowpass"; lfeLp.frequency.value = 135;
      const bassGain = audioCtx.createGain(); bassGain.gain.value = 0.45;
      const bassAn = makeAnalyser(audioCtx);
      midSum.connect(lfeLp); lfeLp.connect(bassGain); bassGain.connect(bassAn);

      // Drums / Rhythm punch EQ
      const drumEq = audioCtx.createBiquadFilter(); drumEq.type = "peaking"; drumEq.frequency.value = 180; drumEq.Q.value = 0.9; drumEq.gain.value = 0;

      // Rear Surround SL / SR + Dedicated 7.1.2 Side Surround (±90° exact ear-side ITD/ILD)
      const instrGain = audioCtx.createGain(); instrGain.gain.value = 1.10;
      const instrAn = makeAnalyser(audioCtx);
      sideSum.connect(instrGain); instrGain.connect(instrAn);
      const instrInv = audioCtx.createGain(); instrInv.gain.value = -1.0;
      instrAn.connect(instrInv);

      const side71Gain = audioCtx.createGain(); side71Gain.gain.value = 0.0;
      const side71Inv = audioCtx.createGain(); side71Inv.gain.value = -1.0;
      const sidePresL = audioCtx.createBiquadFilter(); sidePresL.type = "peaking"; sidePresL.frequency.value = 3200; sidePresL.Q.value = 1.2; sidePresL.gain.value = 1.8;
      const sidePresR = audioCtx.createBiquadFilter(); sidePresR.type = "peaking"; sidePresR.frequency.value = 3200; sidePresR.Q.value = 1.2; sidePresR.gain.value = 1.8;
      const panSideL = makePanner(audioCtx, [-2.5, -0.1, 0.0]);
      const panSideR = makePanner(audioCtx, [ 2.5, -0.1, 0.0]);
      instrAn.connect(side71Gain);
      side71Gain.connect(side71Inv);
      side71Gain.connect(sidePresL); sidePresL.connect(panSideL);
      side71Inv.connect(sidePresR); sidePresR.connect(panSideR);

      const rearDelL = audioCtx.createDelay(0.05); rearDelL.delayTime.value = 0.012;
      const rearDelR = audioCtx.createDelay(0.05); rearDelR.delayTime.value = 0.012;
      const rearCueL = audioCtx.createBiquadFilter(); rearCueL.type = "peaking"; rearCueL.frequency.value = 1200; rearCueL.Q.value = 1.3; rearCueL.gain.value = 3.0;
      const rearCueR = audioCtx.createBiquadFilter(); rearCueR.type = "peaking"; rearCueR.frequency.value = 1200; rearCueR.Q.value = 1.3; rearCueR.gain.value = 3.0;
      const rearLpL = audioCtx.createBiquadFilter(); rearLpL.type = "lowpass"; rearLpL.frequency.value = 4200;
      const rearLpR = audioCtx.createBiquadFilter(); rearLpR.type = "lowpass"; rearLpR.frequency.value = 4200;
      const anSL = makeAnalyser(audioCtx);
      const anSR = makeAnalyser(audioCtx);
      const panSL = makePanner(audioCtx, [-2.4, -0.2, 2.9]);
      const panSR = makePanner(audioCtx, [ 2.4, -0.2, 2.9]);
      instrAn.connect(rearDelL); rearDelL.connect(rearCueL); rearCueL.connect(rearLpL); rearLpL.connect(anSL); anSL.connect(panSL);
      instrInv.connect(rearDelR); rearDelR.connect(rearCueR); rearCueR.connect(rearLpR); rearLpR.connect(anSR); anSR.connect(panSR);

      // Overhead Atmos TopL / TopR (> 1.4 kHz + personalized Blauert overhead peak)
      const topHpL = audioCtx.createBiquadFilter(); topHpL.type = "highpass"; topHpL.frequency.value = 1400;
      const topHpR = audioCtx.createBiquadFilter(); topHpR.type = "highpass"; topHpR.frequency.value = 1400;
      const topPeakL = audioCtx.createBiquadFilter(); topPeakL.type = "peaking"; topPeakL.frequency.value = 8200; topPeakL.Q.value = 1.3; topPeakL.gain.value = 4.5;
      const topPeakR = audioCtx.createBiquadFilter(); topPeakR.type = "peaking"; topPeakR.frequency.value = 8200; topPeakR.Q.value = 1.3; topPeakR.gain.value = 4.5;
      const anTopL = makeAnalyser(audioCtx);
      const anTopR = makeAnalyser(audioCtx);
      const panTopL = makePanner(audioCtx, [-2.0, 3.1, -0.4]);
      const panTopR = makePanner(audioCtx, [ 2.0, 3.1, -0.4]);
      instrAn.connect(topHpL); topHpL.connect(topPeakL); topPeakL.connect(anTopL); anTopL.connect(panTopL);
      instrInv.connect(topHpR); topHpR.connect(topPeakR); topPeakR.connect(anTopR); anTopR.connect(panTopR);

      // Spatial Bus + True Image-Source 3D BRIR Room Convolver!
      const spatialBus = audioCtx.createGain();
      [panFL, panFR, panC, panSideL, panSideR, panSL, panSR, panTopL, panTopR].forEach((p) => p.connect(spatialBus));
      spatialBus.connect(drumEq);
      drumEq.connect(wetSpatialGain);
      bassAn.connect(wetSpatialGain);

      brirConvolverNode = audioCtx.createConvolver();
      reverbWetGain = audioCtx.createGain();
      reverbWetGain.gain.value = 0.34;
      spatialBus.connect(brirConvolverNode);
      brirConvolverNode.connect(reverbWetGain);
      reverbWetGain.connect(wetSpatialGain);

      stemGains = { vocals: vocalGain, bass: bassGain, instruments: instrGain, side71Gain, flGain, frGain, drumEq };
      stemAnalysers = { vocals: vocalAn, drums: anFL, bass: bassAn, instruments: instrAn };
      chAnalysers = {
        FL: anFL, FR: anFR, C: vocalAn, LFE: bassAn, SL: anSL, SR: anSR, TopL: anTopL, TopR: anTopR
      };
      spatialPanners = { panC, panFL, panFR, panSideL, panSideR, panSL, panSR, panTopL, panTopR };
      pinnaNodes = { flNotch, frNotch, rearLpL, rearLpR, topPeakL, topPeakR };

      applyAutoEq($("musicAutoEqSelect")?.value || "flat");
      applySpatialToLocalGraph(buildSpatialPayload());
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }

  function applySpatialToLocalGraph(payload) {
    if (!audioCtx || !dryBypassGain || !wetSpatialGain || !bus8dGain) return;
    const now = audioCtx.currentTime;
    const active = payload.enabled && payload.mode !== "stereo";
    const is8d = active && (payload.mode === "audio_8d" || payload.mode === "orbit_360");
    const dist = Math.max(1.0, Math.min(4.5, Number(payload.distanceM) || 2.8));
    const dScale = dist / 2.8;
    const distNorm = (dist - 1.0) / 3.5;

    dryBypassGain.gain.setTargetAtTime(active ? 0.0 : 1.0, now, 0.04);
    bus8dGain.gain.setTargetAtTime(is8d ? 1.12 : 0.0, now, 0.04);
    wetSpatialGain.gain.setTargetAtTime((active && !is8d) ? 1.12 : 0.0, now, 0.04);

    if (nodes8d.subGain8d) nodes8d.subGain8d.gain.setTargetAtTime(payload.bass * 0.95, now, 0.04);
    if (hallWet8dGain) hallWet8dGain.gain.setTargetAtTime(is8d ? (0.42 + distNorm * 0.25) : 0.0, now, 0.05);

    const is71 = active && payload.mode === "virtual_71";
    const clubBass = payload.mode === "club" ? 1.45 : 1.0;
    if (stemGains.vocals) stemGains.vocals.gain.setTargetAtTime(Math.max(0, payload.vocals * (is71 ? 0.52 : 0.55)), now, 0.04);
    if (stemGains.flGain) stemGains.flGain.gain.setTargetAtTime(payload.vocals < 0.1 ? 0.35 : (is71 ? 0.84 : 0.78), now, 0.04);
    if (stemGains.frGain) stemGains.frGain.gain.setTargetAtTime(payload.vocals < 0.1 ? 0.35 : (is71 ? 0.84 : 0.78), now, 0.04);
    if (stemGains.bass) stemGains.bass.gain.setTargetAtTime(payload.bass * 0.45 * clubBass, now, 0.04);
    if (stemGains.instruments) stemGains.instruments.gain.setTargetAtTime(payload.instruments * (is71 ? 1.25 : 1.10), now, 0.04);
    if (stemGains.side71Gain) stemGains.side71Gain.gain.setTargetAtTime(is71 ? 0.88 : 0.0, now, 0.04);
    if (stemGains.drumEq) stemGains.drumEq.gain.setTargetAtTime(Math.max(-9, Math.min(6, (payload.drums - 1.0) * 6.0)), now, 0.05);

    // Rebuild True Image-Source 3D BRIR when distance/mode changes
    const ep = payload.earProfile || {};
    const brirKey = `${dist.toFixed(1)}|${payload.mode}|${Math.round((ep.itdMs || 0.63) * 100)}`;
    if (brirConvolverNode && brirKey !== lastLocalBrirKey && window.AntSonicBRIR) {
      lastLocalBrirKey = brirKey;
      brirConvolverNode.buffer = window.AntSonicBRIR.buildTrueRoomBRIR(audioCtx, {
        width: dist * 1.9,
        depth: dist * 2.15,
        height: 2.9 + (dist - 2.0) * 0.25,
        listenerX: 0.5,
        listenerZ: 0.62,
        wallType: payload.mode === "concert" ? "hard" : ((payload.mode === "club" || is71) ? "soft" : "medium"),
        itdMs: ep.itdMs || 0.63,
      });
    }

    const baseBrir = payload.mode === "concert" ? 0.48 : (is71 ? 0.26 : (payload.mode === "club" ? 0.24 : 0.38));
    if (reverbWetGain) reverbWetGain.gain.setTargetAtTime((active && !is8d) ? baseBrir * (0.65 + 0.65 * distNorm) : 0.0, now, 0.05);

    // Personalized Pinna (Małżowina) filters
    if (pinnaNodes.topPeakL) {
      const asym = (ep.earAsymHz || 0) * 0.5;
      const topHz = Math.max(6800, Math.min(10000, ep.topFreqHz || 8200));
      const topDb = Math.max(2.0, Math.min(6.8, ep.topGainDb || 4.5));
      const rearHz = Math.max(3000, Math.min(5200, ep.rearDampHz || 4200));
      const notchHz = Math.max(5800, Math.min(9200, ep.horizonNotchHz || 7400));
      const notchDb = Math.max(-4.8, Math.min(-1.4, (ep.horizonNotchDb || -2.8) * 0.75));
      pinnaNodes.topPeakL.frequency.setTargetAtTime(topHz, now, 0.05);
      pinnaNodes.topPeakR.frequency.setTargetAtTime(topHz, now, 0.05);
      pinnaNodes.topPeakL.gain.setTargetAtTime(topDb, now, 0.05);
      pinnaNodes.topPeakR.gain.setTargetAtTime(topDb, now, 0.05);
      pinnaNodes.rearLpL.frequency.setTargetAtTime(rearHz, now, 0.05);
      pinnaNodes.rearLpR.frequency.setTargetAtTime(rearHz, now, 0.05);
      pinnaNodes.flNotch.frequency.setTargetAtTime(notchHz - asym, now, 0.05);
      pinnaNodes.frNotch.frequency.setTargetAtTime(notchHz + asym, now, 0.05);
      pinnaNodes.flNotch.gain.setTargetAtTime(notchDb, now, 0.05);
      pinnaNodes.frNotch.gain.setTargetAtTime(notchDb, now, 0.05);
    }

    if (spatialPanners.panFL) {
      const flSpread = is71 ? 2.75 : 2.2;
      spatialPanners.panFL.positionX.value = -flSpread * dScale; spatialPanners.panFL.positionZ.value = -dist;
      spatialPanners.panFR.positionX.value =  flSpread * dScale; spatialPanners.panFR.positionZ.value = -dist;
      spatialPanners.panC.positionZ.value  = -dist;
      if (spatialPanners.panSideL) {
        spatialPanners.panSideL.positionX.value = -2.5 * dScale; spatialPanners.panSideL.positionZ.value = 0.0;
        spatialPanners.panSideR.positionX.value =  2.5 * dScale; spatialPanners.panSideR.positionZ.value = 0.0;
      }
      spatialPanners.panSL.positionX.value   = -2.4 * dScale; spatialPanners.panSL.positionZ.value   =  2.9 * dScale;
      spatialPanners.panSR.positionX.value   =  2.4 * dScale; spatialPanners.panSR.positionZ.value   =  2.9 * dScale;
      spatialPanners.panTopL.positionX.value = -2.0 * dScale; spatialPanners.panTopL.positionZ.value = -0.4 * dScale;
      spatialPanners.panTopR.positionX.value =  2.0 * dScale; spatialPanners.panTopR.positionZ.value = -0.4 * dScale;
    }

    // TRUE 8D AUDIO 360° SMOOTH CIRCULAR MOTION (12 seconds per full circle around your head!)
    if (is8d && nodes8d.pan8dL) {
      if (!orbitTimer) {
        orbitTimer = setInterval(() => {
          if (!audioCtx || audioCtx.state !== "running" || !nodes8d.pan8dL) return;
          orbitAngle += 0.026;
          const r = Math.max(1.4, Math.min(4.5, Number(spatialState.distanceM) || 2.8));
          const spread = 0.38;
          const aL = orbitAngle - spread;
          const aR = orbitAngle + spread;
          const yBob = Math.sin(orbitAngle * 0.5) * 0.7;
          nodes8d.pan8dL.positionX.value = Math.sin(aL) * r;
          nodes8d.pan8dL.positionZ.value = -Math.cos(aL) * r;
          nodes8d.pan8dL.positionY.value = yBob;
          nodes8d.pan8dR.positionX.value = Math.sin(aR) * r;
          nodes8d.pan8dR.positionZ.value = -Math.cos(aR) * r;
          nodes8d.pan8dR.positionY.value = yBob;

          const curEp = earProfile || loadEarProfileSafe() || {};
          const behindness = Math.max(0, -Math.cos(orbitAngle));
          const targetRearCut = 18000 - behindness * (18000 - Math.max(3600, Math.min(5400, curEp.rearDampHz || 4400)));
          nodes8d.rearShade8d.frequency.setTargetAtTime(targetRearCut, audioCtx.currentTime, 0.06);
        }, 50);
      }
    } else if (orbitTimer) {
      clearInterval(orbitTimer);
      orbitTimer = null;
    }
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
      btn.textContent = karaokeEnabled ? "Karaoke: WŁ (Bez wokalu)" : "Tryb Karaoke";
    }
    pushSpatialConfigToAndroidAndGraph();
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

    let bass = 0;
    for (let i = 0; i < 14; i++) bass += freqBuf[i] || 0;
    bass /= (14 * 255);

    const cx = W * 0.5, cy = H * 0.5;
    const baseR = Math.min(W, H) * (0.20 + bass * 0.14);

    const bars = 64;
    for (let i = 0; i < bars; i++) {
      const val = (freqBuf[i] || 0) / 255;
      const ang = (i / bars) * Math.PI * 2 + vizPhase;
      const r1 = baseR;
      const r2 = baseR + val * Math.min(W, H) * 0.28;
      const hue = (195 + i * 2.6 + (karaokeEnabled ? 70 : 0)) % 360;
      ctx.strokeStyle = `hsla(${hue}, 85%, 64%, ${0.45 + val * 0.55})`;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
      ctx.stroke();
    }

    ctx.fillStyle = "#e8f4ff";
    ctx.font = "600 13px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(karaokeEnabled ? "KARAOKE 5.1.2" : "ANTSONIC 4-STEM 3D", cx, cy + 4);
  }

  function calcRmsPct(an, buf, gainMul = 380) {
    an.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(100, Math.round(Math.sqrt(sum / buf.length) * gainMul));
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
        bar.style.width = `${calcRmsPct(an, buf, 340)}%`;
      });
      Object.entries(stemAnalysers).forEach(([k, an]) => {
        const bar = $(`stemMeter_${k}`);
        if (an && bar) bar.style.width = `${calcRmsPct(an, buf, 360)}%`;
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
    const empty = playlist.length === 0;
    const mp3Tip = "Najpierw dodaj plik MP3 / MP4 (+ Dodaj MP3 / MP4)";
    ["musicPrevBtn", "musicPlayPauseBtn", "musicNextBtn", "musicSeekBar", "musicKaraokeBtn", "musicVizToggleBtn"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.disabled = empty;
      el.classList.toggle("feature-locked", empty);
      if (empty) el.setAttribute("title", mp3Tip);
    });
    if (!listEl) return;
    if (empty) {
      listEl.innerHTML = `<div class="hint" style="margin:6px 0;">Kliknij „+ Dodaj MP3 / MP4”, żeby wgrać własne utwory — zostaną rozłożone na żywo na 4 instrumenty i 8 kanałów (5.1.2).</div>`;
      return;
    }
    listEl.innerHTML = playlist.map((item, idx) => `
      <div class="library-item ${idx === currentIndex ? "active" : ""}" data-music-idx="${idx}" style="cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 10px;">
        <div style="min-width:0;">
          <div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${idx === currentIndex ? "▶ " : ""}${esc(item.title)}</div>
          <div class="hint" style="margin:2px 0 0;">${esc(item.sub || "4 Instrumenty • 8 kanałów 5.1.2")}</div>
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
    if (titleEl) titleEl.textContent = `4 Instrumenty 3D (5.1.2): ${item.title}`;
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
        sub: `${(f.size / (1024 * 1024)).toFixed(1)} MB • ${isVideo ? "MP4 Wideo" : "Audio"} → 4 Instrumenty 3D`,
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
    if (hasAndroidEmbedBridge()) {
      updateAndroidStatusBadge();
      return;
    }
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

  function bindStemControls() {
    const bindSlider = (id, key) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener("input", () => {
        spatialState.stems[key] = clampStem(Number(el.value) / 100);
        if (mutedStems[key] && spatialState.stems[key] > 0) mutedStems[key] = false;
        pushSpatialConfigToAndroidAndGraph();
      });
    };
    bindSlider("stemVocalSlider", "vocals");
    bindSlider("stemDrumsSlider", "drums");
    bindSlider("stemBassSlider", "bass");
    bindSlider("stemInstrSlider", "instruments");
    bindSlider("localStemVocalSlider", "vocals");
    bindSlider("localStemDrumsSlider", "drums");
    bindSlider("localStemBassSlider", "bass");
    bindSlider("localStemInstrSlider", "instruments");

    ["musicDistanceSlider", "localDistanceSlider"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener("input", () => {
        spatialState.distanceM = Math.max(1.0, Math.min(4.5, Number(el.value) || 2.8));
        pushSpatialConfigToAndroidAndGraph();
      });
    });

    const distVal = Math.max(1.0, Math.min(4.5, Number(spatialState.distanceM) || 2.8));
    const dStr = `${distVal.toFixed(1)} m`;
    const ds1 = $("musicDistanceSlider"); if (ds1 && Math.abs(Number(ds1.value) - distVal) > 0.01) ds1.value = distVal.toFixed(1);
    const dv1 = $("musicDistanceVal"); if (dv1) dv1.textContent = dStr;
    const ds2 = $("localDistanceSlider"); if (ds2 && Math.abs(Number(ds2.value) - distVal) > 0.01) ds2.value = distVal.toFixed(1);
    const dv2 = $("localDistanceVal"); if (dv2) dv2.textContent = dStr;

    document.querySelectorAll("[data-stem-mute]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.stemMute;
        mutedStems[k] = !mutedStems[k];
        if (soloStem === k && mutedStems[k]) soloStem = null;
        pushSpatialConfigToAndroidAndGraph();
      });
    });
    document.querySelectorAll("[data-stem-solo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.stemSolo;
        soloStem = soloStem === k ? null : k;
        if (soloStem) mutedStems[k] = false;
        pushSpatialConfigToAndroidAndGraph();
      });
    });

    $("musicStemsResetBtn")?.addEventListener("click", () => {
      spatialState.stems = { vocals: 1.0, drums: 1.0, bass: 1.0, instruments: 1.0 };
      spatialState.distanceM = 2.8;
      Object.keys(mutedStems).forEach((k) => { mutedStems[k] = false; });
      soloStem = null;
      karaokeEnabled = false;
      const kb = $("musicKaraokeBtn");
      if (kb) { kb.classList.remove("primary"); kb.textContent = "Tryb Karaoke"; }
      pushSpatialConfigToAndroidAndGraph();
    });

    $("musicSpatialToggleBtn")?.addEventListener("click", () => {
      if (spatialState.mode === "stereo") {
        spatialState.mode = "audio_8d";
        spatialState.enabled = true;
      } else {
        spatialState.enabled = !spatialState.enabled;
      }
      pushSpatialConfigToAndroidAndGraph();
    });

    $("musicSpatialModeSelect")?.addEventListener("change", (e) => {
      spatialState.mode = e.target.value;
      spatialState.enabled = spatialState.mode !== "stereo";
      pushSpatialConfigToAndroidAndGraph();
    });

    $("musicPresetSelect")?.addEventListener("change", (e) => {
      spatialState.mode = e.target.value;
      spatialState.enabled = spatialState.mode !== "stereo";
      pushSpatialConfigToAndroidAndGraph();
    });

    const toggleDrawer = (open) => {
      stemsDrawerOpen = typeof open === "boolean" ? open : !stemsDrawerOpen;
      const dr = $("musicStemsDrawer");
      if (dr) dr.style.display = stemsDrawerOpen ? "block" : "none";
      $("musicStemsDrawerBtn")?.classList.toggle("primary", stemsDrawerOpen);
      scheduleSyncBounds(40);
      scheduleSyncBounds(180);
    };
    $("musicStemsDrawerBtn")?.addEventListener("click", () => toggleDrawer());
    $("musicStemsCloseBtn")?.addEventListener("click", () => toggleDrawer(false));

    $("musicBgPlayToggleBtn")?.addEventListener("click", () => {
      spatialState.bgPlayback = !spatialState.bgPlayback;
      saveSpatialState();
      if (hasAndroidEmbedBridge() && typeof window.MyAtmosAndroid.setBackgroundPlayback === "function") {
        try { window.MyAtmosAndroid.setBackgroundPlayback(!!spatialState.bgPlayback); } catch (_) {}
      }
      syncSpatialUiControls();
    });

    $("musicBatteryOptBtn")?.addEventListener("click", () => {
      if (hasAndroidEmbedBridge() && typeof window.MyAtmosAndroid.requestBatteryOptimizationExemption === "function") {
        try { window.MyAtmosAndroid.requestBatteryOptimizationExemption(); } catch (_) {}
        setTimeout(() => updateAndroidStatusBadge(), 1500);
      }
    });
  }

  function bindMusicUi() {
    if (musicBound) return;
    musicBound = true;

    // Mark Android APK mode on body so CSS hides PC-only controls and shows Android background/spatial controls
    if (hasAndroidEmbedBridge()) {
      document.body.classList.add("apk-mode");
    }

    renderVuGrid();
    renderPlaylist();
    bindStemControls();
    syncSpatialUiControls();

    // Service tabs (Spotify / YouTube Music / YouTube)
    document.querySelectorAll("[data-music-svc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        showEmbeddedService(btn.dataset.musicSvc, true);
      });
    });

    $("musicNavBackBtn")?.addEventListener("click", () => {
      if (hasAndroidEmbedBridge()) window.MyAtmosAndroid.embedBrowserNav("back");
      else if (hasNativeEmbedBridge()) window.pywebview.api.embed_browser_nav("back").catch(() => {});
    });
    $("musicNavFwdBtn")?.addEventListener("click", () => {
      if (hasAndroidEmbedBridge()) window.MyAtmosAndroid.embedBrowserNav("forward");
      else if (hasNativeEmbedBridge()) window.pywebview.api.embed_browser_nav("forward").catch(() => {});
    });
    $("musicNavReloadBtn")?.addEventListener("click", () => {
      if (hasAndroidEmbedBridge()) window.MyAtmosAndroid.embedBrowserNav("reload");
      else if (hasNativeEmbedBridge()) window.pywebview.api.embed_browser_nav("reload").catch(() => {});
    });
    $("musicMobileReloadBtn")?.addEventListener("click", () => {
      if (hasAndroidEmbedBridge()) window.MyAtmosAndroid.embedBrowserNav("reload");
    });

    // Open Spotify / YouTube as a separate floating desktop window (PC only)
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

    $("musicSubTabBrowserBtn")?.addEventListener("click", () => setMusicSubTab("browser"));
    $("musicSubTabLocalBtn")?.addEventListener("click", () => setMusicSubTab("local"));
    $("musicMobileMp3Btn")?.addEventListener("click", () => setMusicSubTab("local"));

    window.addEventListener("resize", () => scheduleSyncBounds(80));
    window.addEventListener("orientationchange", () => scheduleSyncBounds(220));
    if (typeof ResizeObserver !== "undefined" && $("musicBrowserViewport")) {
      new ResizeObserver(() => scheduleSyncBounds(60)).observe($("musicBrowserViewport"));
    }

    // Hardware 5.1.2 toggle (PC only)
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
          if ((!r.ok || !d.ok) && st) {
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
      if (hasAndroidEmbedBridge() && typeof window.MyAtmosAndroid.notifyLocalPlayback === "function") {
        const cur = playlist[currentIndex];
        try { window.MyAtmosAndroid.notifyLocalPlayback(cur ? cur.title : "AntSonic MP3 3D", true); } catch (_) {}
      }
    });
    mediaEl?.addEventListener("pause", () => {
      if (playBtn) playBtn.textContent = "▶ Odtwórz";
      if (hasAndroidEmbedBridge() && typeof window.MyAtmosAndroid.notifyLocalPlayback === "function") {
        const cur = playlist[currentIndex];
        try { window.MyAtmosAndroid.notifyLocalPlayback(cur ? cur.title : "AntSonic MP3 3D", false); } catch (_) {}
      }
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

    const volEl = $("musicVolSlider");
    if (volEl) {
      volEl.value = String(spatialState.volume ?? 85);
      const lbl = $("musicVolVal");
      if (lbl) lbl.textContent = `${volEl.value}%`;
    }
    $("musicVolSlider")?.addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      spatialState.volume = pct;
      saveSpatialState();
      const v = pct / 100;
      if (masterGain && audioCtx) masterGain.gain.setTargetAtTime(v, audioCtx.currentTime, 0.02);
      const lbl = $("musicVolVal");
      if (lbl) lbl.textContent = `${e.target.value}%`;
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
        btn.textContent = vizEnabled ? "Ukryj Wizualizację 3D" : "Wizualizacja 3D";
      }
      if (vizEnabled) startVuLoop();
    });

    $("musicVizFsBtn")?.addEventListener("click", () => {
      const cv = $("musicVizCanvas");
      if (cv && cv.requestFullscreen) cv.requestFullscreen().catch(() => {});
    });
  }

  // Called by Android MainActivity when lockscreen/Bluetooth buttons are pressed
  window.__antsonicHandleNativeMediaCmd = function (cmd) {
    const mediaEl = $("musicMediaEl");
    if (mediaEl && currentIndex >= 0) {
      if (cmd === "play") mediaEl.play().catch(() => {});
      else if (cmd === "pause") mediaEl.pause();
      else if (cmd === "playPause") {
        if (mediaEl.paused) mediaEl.play().catch(() => {});
        else mediaEl.pause();
      } else if (cmd === "next" && playlist.length) {
        playTrackAt((currentIndex + 1) % playlist.length);
      } else if (cmd === "prev" && playlist.length) {
        playTrackAt((currentIndex - 1 + playlist.length) % playlist.length);
      }
      return;
    }
    // Fallback: toggle movie player play button if active
    const pb = $("playBtn");
    if (pb && !pb.disabled && (cmd === "playPause" || cmd === "pause" || cmd === "play")) {
      pb.click();
    }
  };

  // Called by Android MainActivity when Spotify / YouTube reports live track info & DSP engine
  window.__antsonicOnAndroidMediaUpdate = function (info) {
    updateAndroidStatusBadge(info);
    const st = $("musicBrowserStatus");
    if (st && info && info.title) {
      const dm = info.dspMode;
      const is8d = spatialState.mode === "audio_8d" || spatialState.mode === "orbit_360";
      const is71 = spatialState.mode === "virtual_71";
      const dspName = (dm === "webaudio_71_hrtf" || dm === "webaudio_8d_hrtf" || dm === "webaudio_4stem_hrtf")
        ? (is8d ? "8D Audio 360° HRTF" : (is71 ? "7.1.2 Virtual Surround" : "5.1.2 HRTF 3D"))
        : (dm === "webaudio_waiting" ? "HRTF 3D (Dotknij odtwarzacz)" : "Spotify DRM (Android DSP)");
      const artist = info.artist ? `${info.artist} — ` : "";
      st.textContent = `${info.playing ? "Gra" : "Pauza"}: ${artist}${info.title} • ${dspName} • Działa przy zgaszonym ekranie`;
    }
  };

  function initMusicTab() {
    bindMusicUi();
    isMusicTabVisible = true;
    refreshLiveStatus();
    setMusicSubTab(activeMusicSubTab);
  }

  window.setMusicHeadOrientation = function (yawDeg, pitchDeg) {
    if (!audioCtx || !audioCtx.listener) return;
    const yaw = ((Number(yawDeg) || 0) * Math.PI) / 180;
    const pitch = ((Number(pitchDeg) || 0) * Math.PI) / 180;
    const fx = Math.sin(yaw) * Math.cos(pitch);
    const fy = Math.sin(pitch);
    const fz = -Math.cos(yaw) * Math.cos(pitch);
    const ux = -Math.sin(yaw) * Math.sin(pitch);
    const uy = Math.cos(pitch);
    const uz = Math.cos(yaw) * Math.sin(pitch);
    const l = audioCtx.listener;
    if (l.forwardX) {
      const t = audioCtx.currentTime;
      l.forwardX.setTargetAtTime(fx, t, 0.02);
      l.forwardY.setTargetAtTime(fy, t, 0.02);
      l.forwardZ.setTargetAtTime(fz, t, 0.02);
      l.upX.setTargetAtTime(ux, t, 0.02);
      l.upY.setTargetAtTime(uy, t, 0.02);
      l.upZ.setTargetAtTime(uz, t, 0.02);
    } else if (l.setOrientation) {
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  };

  window.applyMusicEarProfile = function (prof) {
    if (!prof || typeof prof !== "object") return;
    earProfile = { ...(earProfile || {}), ...prof };
    pushSpatialConfigToAndroidAndGraph();
  };

  window.initMusicTab = initMusicTab;
  window.hideEmbeddedMusicBrowser = hideEmbeddedMusicBrowser;
})();
