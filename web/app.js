/* MyAtmos 3D Web Player (5.1.2 HRTF + Optional Sims-style Room) */

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const DEFAULT_ROOM = {
  width: 4.6,
  depth: 5.2,
  height: 2.7,
  listenerX: 0.5, // normalized 0..1
  listenerZ: 0.62, // normalized 0..1 (front wall = 0, back wall = 1)
  wallType: "soft",
};

const DEFAULT_EAR_PROFILE = {
  topFreqHz: 8200,      // Blauert overhead peak frequency
  topGainDb: 5.0,       // Overhead boost (dB)
  horizonNotchHz: 7600, // Horizon pinna notch frequency
  horizonNotchDb: -3.0, // Horizon notch depth (dB)
  rearDampHz: 4600,     // Rear pinna high-frequency shadow (makes sound clearly BEHIND)
  elevationSpread: 1.0, // Vertical separation multiplier
};

function loadEarProfile() {
  try {
    const raw = localStorage.getItem("myatmos_ear_profile");
    if (raw) return { ...DEFAULT_EAR_PROFILE, ...JSON.parse(raw) };
  } catch (_) {}
  return { ...DEFAULT_EAR_PROFILE };
}

function saveEarProfile(prof) {
  try {
    localStorage.setItem("myatmos_ear_profile", JSON.stringify(prof));
  } catch (_) {}
}

const state = {
  outputMode: "headphones", // "headphones" | "cinema"
  loadedFilename: null,
  room: { ...DEFAULT_ROOM },
  earProfile: loadEarProfile(),
  eqFilters: { topPeaks: [], horizonNotches: [], rearLows: [] },
  headCal: {
    active: false,
    queue: [],
    current: null,
    index: 0,
    hits: 0,
  },
  mode3D: true,
  deskXtcEnabled: false,
  deskXtc: {
    distCm: 65,      // Samsung LC34G55T ~65 cm from listener
    spanCm: 96,      // 34" monitor (~80cm) + ~8cm per side
    strength: 0.55,  // RACE crosstalk cancellation gain (max 0.65 for guaranteed stability)
  },
  xtcNodes: null,
  heightEnabled: true,
  soloHeight: false,
  heightBoostDb: 9,
  reverbEnabled: true,
  isPlaying: false,
  duration: 0,
  loadedManifest: null,
  blobUrls: [],
  audioCtx: null,
  stems: {}, // { front, center_lfe, surround, height } -> { el, src, splitter }
  panners: {}, // FL, FR, C, SL, SR, TopL, TopR -> PannerNode
  gains: {},   // FL, FR, C, LFE, SL, SR, TopL, TopR -> GainNode
  analysers: {}, // FL, FR, C, LFE, SL, SR, TopL, TopR -> AnalyserNode (live 3D telemetry)
  mixGroups: { front: 1.0, center: 1.0, surround: 1.0, lfe: 1.0, height: 1.0 },
  mixChannels: { FL: 1.0, FR: 1.0, C: 1.0, LFE: 1.0, SL: 1.0, SR: 1.0, TopL: 1.0, TopR: 1.0 },
  stereoMix: null,
  spatialBus: null,
  reverbConvolver: null,
  reverbGain: null,
  masterGain: null,
};

const els = {
  video: document.getElementById("videoEl"),
  overlay: document.getElementById("videoOverlay"),
  playBtn: document.getElementById("playBtn"),
  seekBar: document.getElementById("seekBar"),
  seekBufferFill: document.getElementById("seekBufferFill"),
  seekPlayedFill: document.getElementById("seekPlayedFill"),
  streamBufferBadge: document.getElementById("streamBufferBadge"),
  openLiveMp4Btn: document.getElementById("openLiveMp4Btn"),
  timeLabel: document.getElementById("timeLabel"),
  mode3dBtn: document.getElementById("mode3dBtn"),
  deskXtcBtn: document.getElementById("deskXtcBtn"),
  deskXtcPanel: document.getElementById("deskXtcPanel"),
  xtcDist: document.getElementById("xtcDist"),
  xtcSpan: document.getElementById("xtcSpan"),
  xtcStrength: document.getElementById("xtcStrength"),
  xtcDistVal: document.getElementById("xtcDistVal"),
  xtcSpanVal: document.getElementById("xtcSpanVal"),
  xtcStrengthVal: document.getElementById("xtcStrengthVal"),
  xtcMathBadge: document.getElementById("xtcMathBadge"),
  heightBtn: document.getElementById("heightBtn"),
  soloHeightBtn: document.getElementById("soloHeightBtn"),
  heightBoost: document.getElementById("heightBoost"),
  heightBoostVal: document.getElementById("heightBoostVal"),
  reverbBtn: document.getElementById("reverbBtn"),
  fullscreenBtn: document.getElementById("fullscreenBtn"),
  statusText: document.getElementById("statusText"),
  decoderBadge: document.getElementById("decoderBadge"),
  libraryList: document.getElementById("libraryList"),
  localFileInput: document.getElementById("localFileInput"),
  pcVideoModeSelect: document.getElementById("pcVideoModeSelect"),
  pickPcMovieBtn: document.getElementById("pickPcMovieBtn"),
  convertBanner: document.getElementById("convertBanner"),
  flyoverBtn: document.getElementById("flyoverBtn"),
  roomCanvas: document.getElementById("roomCanvas"),
  roomW: document.getElementById("roomW"),
  roomD: document.getElementById("roomD"),
  roomH: document.getElementById("roomH"),
  wVal: document.getElementById("wVal"),
  dVal: document.getElementById("dVal"),
  hVal: document.getElementById("hVal"),
  wallType: document.getElementById("wallType"),
  resetRoomBtn: document.getElementById("resetRoomBtn"),
  tabHeadphonesBtn: document.getElementById("tabHeadphonesBtn"),
  tabCinemaBtn: document.getElementById("tabCinemaBtn"),
  cinemaPanel: document.getElementById("cinemaPanel"),
  playLiveAtmosBtn: document.getElementById("playLiveAtmosBtn"),
  refreshDevicesBtn: document.getElementById("refreshDevicesBtn"),
  opticalDevSelect: document.getElementById("opticalDevSelect"),
  heightDevSelect: document.getElementById("heightDevSelect"),
  hwDelaySlider: document.getElementById("hwDelaySlider"),
  hwDelayVal: document.getElementById("hwDelayVal"),
  hwGainSlider: document.getElementById("hwGainSlider"),
  hwGainVal: document.getElementById("hwGainVal"),
  calPlayBtn: document.getElementById("calPlayBtn"),
  calPcMicBtn: document.getElementById("calPcMicBtn"),
  pcMicSelect: document.getElementById("pcMicSelect"),
  calUploadInput: document.getElementById("calUploadInput"),
  calStatusText: document.getElementById("calStatusText"),
  liveSourceSelect: document.getElementById("liveSourceSelect"),
  liveStartBtn: document.getElementById("liveStartBtn"),
  liveStopBtn: document.getElementById("liveStopBtn"),
  liveStatusText: document.getElementById("liveStatusText"),
  toggleHeadCalBtn: document.getElementById("toggleHeadCalBtn"),
  headCalBox: document.getElementById("headCalBox"),
  startHeadCalBtn: document.getElementById("startHeadCalBtn"),
  replayHeadCalBtn: document.getElementById("replayHeadCalBtn"),
  resetEarProfileBtn: document.getElementById("resetEarProfileBtn"),
  headCalStatus: document.getElementById("headCalStatus"),
  earProfileInfo: document.getElementById("earProfileInfo"),
};

// ------------------------------------------------------------
// 1. Web Audio 5.1.2 HRTF Engine
// ------------------------------------------------------------
function ensureAudioContext() {
  if (!state.audioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new AudioCtx();
    buildAudioGraph();
  }
  if (state.audioCtx.state === "suspended") {
    state.audioCtx.resume();
  }
  return state.audioCtx;
}

function buildAudioGraph() {
  const ctx = state.audioCtx;

  state.masterGain = ctx.createGain();
  state.masterGain.gain.value = 1.0;

  // 5-band AutoEQ headphone correction chain (shared with Headphones & Head Tracking tab)
  const eqFreqs = [60, 250, 1000, 4000, 10000];
  state.autoEqNodes = eqFreqs.map((freq, idx) => {
    const f = ctx.createBiquadFilter();
    f.type = idx === 0 ? "lowshelf" : (idx === eqFreqs.length - 1 ? "highshelf" : "peaking");
    f.frequency.value = freq;
    f.Q.value = 1.0;
    f.gain.value = 0;
    return f;
  });
  let eqTail = state.masterGain;
  state.autoEqNodes.forEach((f) => { eqTail.connect(f); eqTail = f; });
  eqTail.connect(ctx.destination);
  if (typeof window.applyMovieAutoEq === "function") {
    window.applyMovieAutoEq(localStorage.getItem("antsonic_autoeq_profile") || "flat");
  }

  state.spatialBus = ctx.createGain();

  // Acyclic 2-tap Feedforward Crosstalk Cancellation (XTC) for near-field desktop speakers!
  // Uses exact sub-millisecond DelayNodes (no feedback cycle, so exact 0.2-0.5ms delay works in Web Audio).
  const xtcSplit = ctx.createChannelSplitter(2);
  const xtcMerge = ctx.createChannelMerger(2);
  const sumL = ctx.createGain();
  const sumR = ctx.createGain();

  state.spatialBus.connect(xtcSplit);
  xtcSplit.connect(sumL, 0);
  xtcSplit.connect(sumR, 1);

  const makeXtcBranch = (delaySec, gainVal) => {
    const d = ctx.createDelay(0.05);
    d.delayTime.value = delaySec;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 180;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 5200;
    const g = ctx.createGain();
    g.gain.value = gainVal;
    d.connect(hp);
    hp.connect(lp);
    lp.connect(g);
    return { d, g };
  };

  // Tap 1 (-g at dt): cancels primary contralateral crosstalk (R->L and L->R)
  const tap1R2L = makeXtcBranch(0.00032, 0.0);
  const tap1L2R = makeXtcBranch(0.00032, 0.0);
  xtcSplit.connect(tap1R2L.d, 1);
  tap1R2L.g.connect(sumL);
  xtcSplit.connect(tap1L2R.d, 0);
  tap1L2R.g.connect(sumR);

  // Tap 2 (+g^2 at 2*dt): cancels secondary cancellation wave (ipsilateral L->L and R->R)
  const tap2L2L = makeXtcBranch(0.00064, 0.0);
  const tap2R2R = makeXtcBranch(0.00064, 0.0);
  xtcSplit.connect(tap2L2L.d, 0);
  tap2L2L.g.connect(sumL);
  xtcSplit.connect(tap2R2R.d, 1);
  tap2R2R.g.connect(sumR);

  sumL.connect(xtcMerge, 0, 0);
  sumR.connect(xtcMerge, 0, 1);
  xtcMerge.connect(state.masterGain);

  state.xtcNodes = { tap1R2L, tap1L2R, tap2L2L, tap2R2R };
  updateDeskXtc();

  // Synthetic room reverb (ConvolverNode)
  state.reverbConvolver = ctx.createConvolver();
  state.reverbGain = ctx.createGain();
  state.reverbGain.gain.value = state.reverbEnabled ? 0.16 : 0.0;
  state.spatialBus.connect(state.reverbConvolver);
  state.reverbConvolver.connect(state.reverbGain);
  state.reverbGain.connect(state.masterGain);

  // Create 7 positional HRTF PannerNodes with personalized ear-profile elevation & rear EQ
  state.eqFilters = { topPeaks: [], horizonNotches: [], rearLows: [] };
  const positional = ["FL", "FR", "C", "SL", "SR", "TopL", "TopR"];
  for (const ch of positional) {
    const gain = ctx.createGain();
    gain.gain.value = 1.0;

    const panner = ctx.createPanner();
    panner.panningModel = "HRTF";
    panner.distanceModel = "inverse";
    panner.refDistance = 1.6;
    panner.maxDistance = 20;
    panner.rolloffFactor = 0.4;

    if (ch === "TopL" || ch === "TopR") {
      // Overhead cues: gentle highpass + personalized Blauert overhead band boost
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 175;

      const blauertTop = ctx.createBiquadFilter();
      blauertTop.type = "peaking";
      blauertTop.frequency.value = state.earProfile.topFreqHz;
      blauertTop.Q.value = 1.4;
      blauertTop.gain.value = state.earProfile.topGainDb;
      state.eqFilters.topPeaks.push(blauertTop);

      gain.connect(hp);
      hp.connect(blauertTop);
      blauertTop.connect(panner);
    } else if (ch === "SL" || ch === "SR") {
      // Rear horizon cues: pinna-level notch + Blauert "behind" band (~1.2 kHz) + rear pinna shadow
      const horizonNotch = ctx.createBiquadFilter();
      horizonNotch.type = "peaking";
      horizonNotch.frequency.value = state.earProfile.horizonNotchHz;
      horizonNotch.Q.value = 2.0;
      horizonNotch.gain.value = state.earProfile.horizonNotchDb;
      state.eqFilters.horizonNotches.push(horizonNotch);

      const blauertRear = ctx.createBiquadFilter();
      blauertRear.type = "peaking";
      blauertRear.frequency.value = 1200;
      blauertRear.Q.value = 1.3;
      blauertRear.gain.value = 3.0;

      const rearLp = ctx.createBiquadFilter();
      rearLp.type = "lowpass";
      rearLp.frequency.value = state.earProfile.rearDampHz;
      rearLp.Q.value = 0.7;
      state.eqFilters.rearLows.push(rearLp);

      gain.connect(horizonNotch);
      horizonNotch.connect(blauertRear);
      blauertRear.connect(rearLp);
      rearLp.connect(panner);
    } else {
      // Front horizon cues: pinna-level notch so front stays firmly at eye level
      const horizonNotch = ctx.createBiquadFilter();
      horizonNotch.type = "peaking";
      horizonNotch.frequency.value = state.earProfile.horizonNotchHz;
      horizonNotch.Q.value = 2.0;
      horizonNotch.gain.value = state.earProfile.horizonNotchDb;
      state.eqFilters.horizonNotches.push(horizonNotch);

      gain.connect(horizonNotch);
      horizonNotch.connect(panner);
    }

    panner.connect(state.spatialBus);

    state.gains[ch] = gain;
    state.panners[ch] = panner;

    const an = ctx.createAnalyser();
    an.fftSize = 256;
    an.smoothingTimeConstant = 0.65;
    gain.connect(an);
    state.analysers[ch] = an;
  }

  // LFE (subwoofer): omnidirectional punchy low-pass directly to master
  const lfeGain = ctx.createGain();
  lfeGain.gain.value = 1.15;
  const lfeFilter = ctx.createBiquadFilter();
  lfeFilter.type = "lowpass";
  lfeFilter.frequency.value = 140;
  lfeGain.connect(lfeFilter);
  lfeFilter.connect(state.masterGain);
  state.gains["LFE"] = lfeGain;

  const lfeAn = ctx.createAnalyser();
  lfeAn.fftSize = 256;
  lfeAn.smoothingTimeConstant = 0.65;
  lfeGain.connect(lfeAn);
  state.analysers["LFE"] = lfeAn;

  updateSpatialPositions();
  rebuildRoomImpulse();
}

function getSpeakerCoordsMeters() {
  const { width: W, depth: D, height: H } = state.room;
  const spread = state.earProfile.elevationSpread || 1.0;
  const earY = 1.2; // seated ear height in meters
  const groundY = earY - 0.45 * spread; // slightly below ear level to counter KEMAR upward bias
  const topY = earY + Math.max(1.8, H - earY + 0.7) * spread; // steep overhead elevation
  const lx = state.room.listenerX * W;
  const lz = state.room.listenerZ * D;

  // Coordinates relative to listener:
  // +X = right, +Y = up, -Z = forward (Web Audio convention)
  const rel = (x, y, z) => ({
    x: x - lx,
    y: y - earY,
    z: z - lz,
  });

  return {
    FL: rel(W * 0.16, groundY, D * 0.12),
    FR: rel(W * 0.84, groundY, D * 0.12),
    C: rel(W * 0.50, groundY, D * 0.10),
    // True rear angles (~140° behind the listener, not sideways at 110°!)
    SL: rel(W * 0.24, groundY, D * 0.96),
    SR: rel(W * 0.76, groundY, D * 0.96),
    TopL: rel(W * 0.14, topY, D * 0.48),
    TopR: rel(W * 0.86, topY, D * 0.48),
  };
}

function updateSpatialPositions() {
  if (!state.audioCtx) return;
  const ctx = state.audioCtx;
  const now = ctx.currentTime;
  const coords = getSpeakerCoordsMeters();

  for (const [ch, pos] of Object.entries(coords)) {
    const p = state.panners[ch];
    if (!p) continue;
    if (state.mode3D) {
      p.panningModel = "HRTF";
      p.positionX.setTargetAtTime(pos.x, now, 0.03);
      p.positionY.setTargetAtTime(pos.y, now, 0.03);
      p.positionZ.setTargetAtTime(pos.z, now, 0.03);
    } else {
      // Flat stereo comparison mode
      p.panningModel = "equalpower";
      const flatX = ch.endsWith("L") ? -1.5 : ch.endsWith("R") ? 1.5 : 0;
      p.positionX.setTargetAtTime(flatX, now, 0.03);
      p.positionY.setTargetAtTime(0, now, 0.03);
      p.positionZ.setTargetAtTime(-1.0, now, 0.03);
    }
  }

  // Ground channels (muted when SOLO height is active) + Live 5.1.2 per-channel multipliers
  const mg = state.mixGroups || { front: 1, center: 1, surround: 1, lfe: 1, height: 1 };
  const mc = state.mixChannels || { FL: 1, FR: 1, C: 1, LFE: 1, SL: 1, SR: 1, TopL: 1, TopR: 1 };
  const gGain = state.soloHeight ? 0.0 : 1.0;
  if (state.gains.FL) state.gains.FL.gain.setTargetAtTime(gGain * mg.front * (mc.FL ?? 1), now, 0.03);
  if (state.gains.FR) state.gains.FR.gain.setTargetAtTime(gGain * mg.front * (mc.FR ?? 1), now, 0.03);
  if (state.gains.C) state.gains.C.gain.setTargetAtTime(gGain * mg.center * (mc.C ?? 1), now, 0.03);
  if (state.gains.SL) state.gains.SL.gain.setTargetAtTime(gGain * mg.surround * (mc.SL ?? 1), now, 0.03);
  if (state.gains.SR) state.gains.SR.gain.setTargetAtTime(gGain * mg.surround * (mc.SR ?? 1), now, 0.03);
  if (state.gains.LFE) {
    state.gains.LFE.gain.setTargetAtTime(state.soloHeight ? 0.0 : 1.15 * mg.lfe * (mc.LFE ?? 1), now, 0.03);
  }

  // Height channels gain (dB boost slider + per-channel TopL / TopR sliders)
  const boostLin = Math.pow(10, state.heightBoostDb / 20);
  const hGain = (state.heightEnabled || state.soloHeight) ? boostLin * mg.height : 0.0;
  if (state.gains.TopL) state.gains.TopL.gain.setTargetAtTime(hGain * (mc.TopL ?? 1), now, 0.03);
  if (state.gains.TopR) state.gains.TopR.gain.setTargetAtTime(hGain * (mc.TopR ?? 1), now, 0.03);

  // Reverb toggle
  if (state.reverbGain) {
    const rWet = state.mode3D && state.reverbEnabled ? getWallWetLevel() : 0.0;
    state.reverbGain.gain.setTargetAtTime(rWet, now, 0.05);
  }
}

function getWallWetLevel() {
  if (state.room.wallType === "soft") return 0.13;
  if (state.room.wallType === "medium") return 0.22;
  return 0.34;
}

function rebuildRoomImpulse() {
  if (!state.audioCtx || !state.reverbConvolver) return;
  const ctx = state.audioCtx;
  const sr = ctx.sampleRate;
  const vol = state.room.width * state.room.depth * state.room.height;
  const baseDecay = state.room.wallType === "soft" ? 0.28 : state.room.wallType === "medium" ? 0.52 : 0.9;
  const rt60 = Math.min(1.4, baseDecay * Math.pow(vol / 60, 0.33));
  const length = Math.max(1024, Math.floor(sr * rt60));
  const impulse = ctx.createBuffer(2, length, sr);

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      // Exponentially decaying stereo noise + slight early reflection gap
      const env = i < sr * 0.008 ? 0 : Math.pow(1 - t, 2.6);
      data[i] = (Math.random() * 2 - 1) * env * 0.5;
    }
  }
  state.reverbConvolver.buffer = impulse;
  updateSpatialPositions();
}

// ------------------------------------------------------------
// 2. Loading `.myatmos` (from Server OR Local Phone File)
// ------------------------------------------------------------
function cleanupCurrentMedia() {
  pauseAll();
  for (const key of Object.keys(state.stems)) {
    const s = state.stems[key];
    try {
      s.el.pause();
      s.el.src = "";
      s.src.disconnect();
      s.splitter.disconnect();
    } catch (_) {}
  }
  state.stems = {};
  els.video.src = "";
  for (const url of state.blobUrls) {
    URL.revokeObjectURL(url);
  }
  state.blobUrls = [];
  state.loadedManifest = null;
}

function attachStem(stemKey, url, leftChannelName, rightChannelName) {
  const ctx = ensureAudioContext();
  const audioEl = new Audio();
  audioEl.crossOrigin = "anonymous";
  audioEl.preload = "auto";
  audioEl.src = url;

  const src = ctx.createMediaElementSource(audioEl);
  const splitter = ctx.createChannelSplitter(2);
  src.connect(splitter);
  splitter.connect(state.gains[leftChannelName], 0);
  splitter.connect(state.gains[rightChannelName], 1);

  state.stems[stemKey] = { el: audioEl, src, splitter };
}

async function loadPackageUrls(manifest, urls) {
  cleanupCurrentMedia();
  ensureAudioContext();
  state.loadedManifest = manifest;

  if (manifest.hasVideo && urls.video) {
    els.video.src = urls.video;
    els.overlay.classList.add("hidden");
    els.fullscreenBtn.disabled = false;
  } else {
    els.overlay.classList.remove("hidden");
    els.overlay.innerHTML = `<strong>${escapeHtml(manifest.title)}</strong><span>Tryb samego dźwięku 5.1.2 (bez wideo)</span>`;
    els.fullscreenBtn.disabled = true;
  }

  attachStem("front", urls.front, "FL", "FR");
  attachStem("center_lfe", urls.center_lfe, "C", "LFE");
  attachStem("surround", urls.surround, "SL", "SR");
  attachStem("height", urls.height, "TopL", "TopR");

  state.duration = manifest.duration || 0;
  els.seekBar.max = state.duration || 100;
  els.seekBar.value = 0;
  els.seekBar.disabled = false;
  els.playBtn.disabled = false;
  els.playBtn.textContent = "▶ Odtwórz";
  els.statusText.textContent = `Załadowano: ${manifest.title}`;
  els.decoderBadge.textContent = manifest.decoder ? `Dekoder: ${manifest.decoder}` : "";
  updateTimeDisplay(0, state.duration);
}

// Zero-dependency reader for ZIP_STORED `.myatmos` files loaded locally on phone
async function parseStoredZip(file) {
  const tailSize = Math.min(file.size, 65557);
  const tailBuf = new DataView(await file.slice(file.size - tailSize).arrayBuffer());
  let eocdOffset = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (tailBuf.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Nieprawidłowy plik .myatmos (brak nagłówka ZIP).");

  const cdEntries = tailBuf.getUint16(eocdOffset + 10, true);
  const cdSize = tailBuf.getUint32(eocdOffset + 12, true);
  const cdOffset = tailBuf.getUint32(eocdOffset + 16, true);
  const cdBuf = new DataView(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const entries = {};

  let p = 0;
  for (let i = 0; i < cdEntries; i++) {
    if (cdBuf.getUint32(p, true) !== 0x02014b50) break;
    const compMethod = cdBuf.getUint16(p + 10, true);
    const compSize = cdBuf.getUint32(p + 20, true);
    const nameLen = cdBuf.getUint16(p + 28, true);
    const extraLen = cdBuf.getUint16(p + 30, true);
    const commentLen = cdBuf.getUint16(p + 32, true);
    const localHdrOffset = cdBuf.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cdBuf.buffer, p + 46, nameLen));

    if (compMethod !== 0) {
      throw new Error(`Plik ${name} jest skompresowany metodą ${compMethod} — wymagany ZIP_STORED.`);
    }

    // Read local header to find exact data start
    const lhBuf = new DataView(await file.slice(localHdrOffset, localHdrOffset + 30).arrayBuffer());
    const lhNameLen = lhBuf.getUint16(26, true);
    const lhExtraLen = lhBuf.getUint16(28, true);
    const dataStart = localHdrOffset + 30 + lhNameLen + lhExtraLen;
    entries[name] = file.slice(dataStart, dataStart + compSize);

    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function loadFromLocalFile(file) {
  try {
    stopLiveStream(true);
    els.statusText.textContent = `Otwieranie ${file.name}...`;
    const entries = await parseStoredZip(file);
    if (!entries["manifest.json"]) throw new Error("Brak manifest.json w paczce.");
    const manifest = JSON.parse(await entries["manifest.json"].text());

    const makeUrl = (blob, type) => {
      if (!blob) return null;
      const url = URL.createObjectURL(new Blob([blob], { type }));
      state.blobUrls.push(url);
      return url;
    };

    const urls = {
      video: makeUrl(entries["video.mp4"], "video/mp4"),
      front: makeUrl(entries[manifest.stems.front], "audio/mp4"),
      center_lfe: makeUrl(entries[manifest.stems.center_lfe], "audio/mp4"),
      surround: makeUrl(entries[manifest.stems.surround], "audio/mp4"),
      height: makeUrl(entries[manifest.stems.height], "audio/mp4"),
    };
    await loadPackageUrls(manifest, urls);
  } catch (err) {
    els.statusText.textContent = `Błąd: ${err.message}`;
    console.error(err);
  }
}

function getAndroidGdriveProxyUrl() {
  try {
    if (window.MyAtmosAndroid && typeof window.MyAtmosAndroid.getProxyUrl === "function") {
      return String(window.MyAtmosAndroid.getProxyUrl() || "").replace(/\/+$/, "");
    }
  } catch (_) {}
  return "";
}

async function loadFromGdriveProxy(fileId, filename) {
  const proxyBase = getAndroidGdriveProxyUrl();
  if (!proxyBase) return;
  try {
    stopLiveStream(true);
    state.loadedFilename = filename;
    window._antsonicCurrentMovie = filename;
    const npTitle = document.getElementById("playerNowPlayingTitle");
    if (npTitle) npTitle.textContent = filename.replace(/\.myatmos$/i, "").replace(/[._]+/g, " ");
    els.statusText.textContent = `Łączenie z Dyskiem Google: ${filename}...`;
    const res = await fetch(`${proxyBase}/gdrive/open/${encodeURIComponent(fileId)}`);
    const data = await res.json();
    if (!res.ok || !data.ok || !data.manifest) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const manifest = data.manifest;
    const base = `${proxyBase}/gdrive/media/${encodeURIComponent(fileId)}`;
    const urls = {
      video: manifest.hasVideo ? `${base}/video.mp4` : null,
      front: `${base}/${manifest.stems.front}`,
      center_lfe: `${base}/${manifest.stems.center_lfe}`,
      surround: `${base}/${manifest.stems.surround}`,
      height: `${base}/${manifest.stems.height}`,
    };
    await loadPackageUrls(manifest, urls);
    els.statusText.textContent = `Gotowe (Dysk Google 5.1.2): ${filename} (${data.totalSizeMB} MB) — kliknij Odtwórz.`;
  } catch (err) {
    els.statusText.textContent = `Błąd ładowania z Dysku Google: ${err.message}`;
  }
}

async function loadFromServer(filename) {
  try {
    stopLiveStream(true);
    state.loadedFilename = filename;
    window._antsonicCurrentMovie = filename;
    const npTitle = document.getElementById("playerNowPlayingTitle");
    if (npTitle) npTitle.textContent = filename.replace(/\.myatmos$/i, "").replace(/[._]+/g, " ");
    els.statusText.textContent = `Ładowanie ${filename} z PC...`;
    const base = `/media/${encodeURIComponent(filename)}`;
    const res = await fetch(`${base}/manifest.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const manifest = await res.json();
    const urls = {
      video: manifest.hasVideo ? `${base}/video.mp4` : null,
      front: `${base}/${manifest.stems.front}`,
      center_lfe: `${base}/${manifest.stems.center_lfe}`,
      surround: `${base}/${manifest.stems.surround}`,
      height: `${base}/${manifest.stems.height}`,
    };
    await loadPackageUrls(manifest, urls);
    if (state.outputMode === "cinema") {
      await loadFileIntoCinemaEngine(filename);
    }
  } catch (err) {
    els.statusText.textContent = `Błąd ładowania z serwera: ${err.message}`;
  }
}

// ------------------------------------------------------------
// 3. Synchronized Playback Control
// ------------------------------------------------------------
function getAllMediaElements() {
  const list = Object.values(state.stems).map((s) => s.el);
  if (state.loadedManifest && state.loadedManifest.hasVideo) {
    list.unshift(els.video);
  }
  return list;
}

let _internalVideoControl = false;

async function playAll() {
  if (liveStream.active) {
    await playLiveStream();
    return;
  }
  if (state.outputMode === "cinema") {
    if (!state.loadedFilename) {
      els.statusText.textContent = "Najpierw załaduj film z biblioteki powyżej!";
      return;
    }
    const startSec = els.video.currentTime || parseFloat(els.seekBar.value) || 0;
    const res = await fetch("/api/cinema/play", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startSec }),
    });
    const data = await res.json();
    if (!data.ok) {
      els.statusText.textContent = `❌ ${data.error}`;
      return;
    }
    if (state.loadedManifest && state.loadedManifest.hasVideo) {
      _internalVideoControl = true;
      els.video.currentTime = startSec;
      els.video.play().catch(() => {});
      setTimeout(() => { _internalVideoControl = false; }, 120);
    }
    state.isPlaying = true;
    els.playBtn.textContent = "⏸ Pauza";
    els.statusText.textContent = `🔊 ${data.status}`;
    return;
  }

  ensureAudioContext();
  const elsList = getAllMediaElements();
  if (!elsList.length) return;
  const master = elsList[0];
  const t = master.currentTime || 0;
  _internalVideoControl = true;
  for (const m of elsList) {
    if (Math.abs(m.currentTime - t) > 0.05) m.currentTime = t;
  }
  await Promise.all(elsList.map((m) => m.play().catch(() => {})));
  setTimeout(() => { _internalVideoControl = false; }, 120);
  state.isPlaying = true;
  els.playBtn.textContent = "⏸ Pauza";
}

function pauseAll() {
  if (liveStream.active) {
    pauseLiveStream();
    return;
  }
  if (state.outputMode === "cinema") {
    fetch("/api/cinema/stop", { method: "POST" }).catch(() => {});
  }
  _internalVideoControl = true;
  for (const m of getAllMediaElements()) {
    m.pause();
  }
  setTimeout(() => { _internalVideoControl = false; }, 120);
  state.isPlaying = false;
  els.playBtn.textContent = "▶ Odtwórz";
}

function seekAll(timeSec) {
  if (liveStream.active) {
    seekLiveStream(timeSec);
    return;
  }
  _internalVideoControl = true;
  for (const m of getAllMediaElements()) {
    if (Math.abs((m.currentTime || 0) - timeSec) > 0.04) {
      m.currentTime = timeSec;
    }
  }
  setTimeout(() => { _internalVideoControl = false; }, 120);
  updateTimeDisplay(timeSec, state.duration);
  if (state.outputMode === "cinema" && state.isPlaying) {
    fetch("/api/cinema/play", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ startSec: timeSec }),
    }).catch(() => {});
  }
}

// Keep fullscreen native <video> Play / Pause / Seek controls strictly synced with all 5.1.2 stems!
if (els.video) {
  els.video.addEventListener("pause", () => {
    if (_internalVideoControl || els.video.seeking) return;
    if (state.isPlaying) pauseAll();
  });
  els.video.addEventListener("play", () => {
    if (_internalVideoControl) return;
    if (!state.isPlaying && state.loadedManifest) playAll();
  });
  els.video.addEventListener("seeked", () => {
    if (_internalVideoControl || !state.loadedManifest) return;
    seekAll(els.video.currentTime || 0);
  });
}

window.setAtmosPlaybackRate = function (rate) {
  const r = Math.max(0.25, Math.min(2.0, Number(rate) || 1.0));
  for (const m of getAllMediaElements()) {
    try { m.playbackRate = r; } catch (_) {}
  }
  if (els.video) {
    try { els.video.playbackRate = r; } catch (_) {}
  }
};

window.setAtmosLoop = function (enabled) {
  const flag = !!enabled;
  for (const m of getAllMediaElements()) {
    try { m.loop = flag; } catch (_) {}
  }
  if (els.video) {
    try { els.video.loop = flag; } catch (_) {}
  }
};

// Keep all 4 stems + video tightly locked (drift correction every 250ms)
setInterval(() => {
  if (!state.isPlaying) return;
  if (state.outputMode === "cinema") {
    // In Cinema hardware mode, browser stems stay paused; only track video progress
    const t = els.video.currentTime || 0;
    const dur = els.video.duration || state.duration;
    if (dur && isFinite(dur)) {
      state.duration = dur;
      els.seekBar.max = dur;
      els.seekBar.value = t;
      updateTimeDisplay(t, dur);
    }
    if (els.video.ended) pauseAll();
    return;
  }
  const list = getAllMediaElements();
  if (!list.length) return;
  const master = list[0];
  const t = master.currentTime;
  const dur = master.duration || state.duration;
  if (dur && isFinite(dur)) {
    state.duration = dur;
    els.seekBar.max = dur;
    els.seekBar.value = t;
    updateTimeDisplay(t, dur);
  }
  for (let i = 1; i < list.length; i++) {
    const drift = Math.abs(list[i].currentTime - t);
    if (drift > 0.07) {
      list[i].currentTime = t;
    }
  }
  if (master.ended) {
    pauseAll();
  }
}, 250);

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

function updateTimeDisplay(cur, dur) {
  els.timeLabel.textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
  const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
  if (els.seekPlayedFill) els.seekPlayedFill.style.width = `${pct.toFixed(2)}%`;
  if (!liveStream.active && els.seekBufferFill) {
    els.seekBufferFill.style.width = state.loadedManifest ? "100%" : "0%";
  }
}

// ------------------------------------------------------------
// 3b. YouTube-Style Progressive Live MP4/MKV 5.1.2 Streamer
// ------------------------------------------------------------
const liveStream = {
  active: false,
  sessionId: null,
  title: "",
  duration: 0,
  chunkSec: 10.0,
  totalChunks: 0,
  readyChunks: 0,
  bufferedSec: 0,
  bufferedPct: 0,
  videoReady: false,
  videoBound: false,
  done: false,
  pollTimer: null,
  chunkCache: new Map(), // idx -> Promise<{front, center_lfe, surround, height}>
  activeSources: [],
  playingChunkIdx: -1,
};

function stopLiveStreamAudio() {
  for (const src of liveStream.activeSources) {
    try { src.onended = null; src.stop(); src.disconnect(); } catch (_) {}
  }
  liveStream.activeSources = [];
  liveStream.playingChunkIdx = -1;
}

function stopLiveStream(notifyServer = true) {
  stopLiveStreamAudio();
  if (liveStream.pollTimer) {
    clearInterval(liveStream.pollTimer);
    liveStream.pollTimer = null;
  }
  const wasActive = liveStream.active;
  liveStream.active = false;
  liveStream.sessionId = null;
  liveStream.videoBound = false;
  liveStream.chunkCache.clear();
  if (els.streamBufferBadge) els.streamBufferBadge.style.display = "none";
  if (wasActive && notifyServer) {
    fetch("/api/stream/stop", { method: "POST" }).catch(() => {});
  }
}

async function fetchDecodedChunk(idx) {
  if (!liveStream.active || !liveStream.sessionId) return null;
  if (liveStream.chunkCache.has(idx)) return liveStream.chunkCache.get(idx);
  const sid = liveStream.sessionId;
  const ctx = ensureAudioContext();
  const keys = ["front", "center_lfe", "surround", "height"];
  const prom = (async () => {
    const out = {};
    await Promise.all(
      keys.map(async (k) => {
        const res = await fetch(`/api/stream/chunk/${encodeURIComponent(sid)}/${idx}/${k}`);
        if (!res.ok) throw new Error(`Chunk ${idx}/${k} HTTP ${res.status}`);
        const ab = await res.arrayBuffer();
        out[k] = await ctx.decodeAudioData(ab);
      })
    );
    return out;
  })();
  liveStream.chunkCache.set(idx, prom);
  return prom;
}

async function startLiveStreamAt(sec) {
  if (!liveStream.active) return;
  stopLiveStreamAudio();
  const clamped = Math.max(0, Math.min(Math.max(0, liveStream.bufferedSec - 0.1), sec));
  const chunkIdx = Math.min(liveStream.totalChunks - 1, Math.floor(clamped / liveStream.chunkSec));
  const offsetInChunk = Math.max(0, clamped - chunkIdx * liveStream.chunkSec);

  if (chunkIdx >= liveStream.readyChunks) {
    els.statusText.textContent = `Buforowanie segmentu #${chunkIdx + 1}... (${liveStream.bufferedPct}%)`;
    return;
  }

  const ctx = ensureAudioContext();
  if (ctx.state === "suspended") await ctx.resume();
  const bufs = await fetchDecodedChunk(chunkIdx);
  if (!bufs || !liveStream.active || !state.isPlaying) return;

  // Preload next chunk in background if ready
  if (chunkIdx + 1 < liveStream.readyChunks) {
    fetchDecodedChunk(chunkIdx + 1).catch(() => {});
  }

  const pairs = [
    ["front", "FL", "FR"],
    ["center_lfe", "C", "LFE"],
    ["surround", "SL", "SR"],
    ["height", "TopL", "TopR"],
  ];
  liveStream.playingChunkIdx = chunkIdx;
  const created = [];
  for (const [key, chL, chR] of pairs) {
    const buf = bufs[key];
    if (!buf) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const splitter = ctx.createChannelSplitter(2);
    src.connect(splitter);
    splitter.connect(state.gains[chL], 0);
    splitter.connect(state.gains[chR], 1);
    src.start(0, Math.min(Math.max(0, buf.duration - 0.02), offsetInChunk));
    created.push(src);
  }
  liveStream.activeSources = created;
  if (created[0]) {
    created[0].onended = () => {
      if (!liveStream.active || !state.isPlaying) return;
      const nextIdx = chunkIdx + 1;
      if (nextIdx < liveStream.totalChunks) {
        startLiveStreamAt(nextIdx * liveStream.chunkSec).catch(() => {});
      } else {
        pauseLiveStream();
      }
    };
  }
}

async function playLiveStream() {
  if (!liveStream.active) return;
  if (liveStream.readyChunks < 1) {
    els.statusText.textContent = "Czekam na pierwszy 10s segment 5.1.2...";
    return;
  }
  ensureAudioContext();
  state.isPlaying = true;
  els.playBtn.textContent = "⏸ Pauza";
  const cur = els.video.currentTime || parseFloat(els.seekBar.value) || 0;
  if (liveStream.videoBound) {
    els.video.play().catch(() => {});
  }
  await startLiveStreamAt(cur);
}

function pauseLiveStream() {
  stopLiveStreamAudio();
  if (liveStream.videoBound) els.video.pause();
  state.isPlaying = false;
  els.playBtn.textContent = "▶ Odtwórz";
}

function seekLiveStream(timeSec) {
  const maxAllowed = Math.max(0, liveStream.bufferedSec - 0.25);
  const target = Math.max(0, Math.min(maxAllowed, timeSec));
  if (liveStream.videoBound) els.video.currentTime = target;
  els.seekBar.value = target;
  updateTimeDisplay(target, liveStream.duration);
  if (state.isPlaying) {
    startLiveStreamAt(target).catch(() => {});
  }
}

async function pollLiveStreamStatus() {
  if (!liveStream.active || !liveStream.sessionId) return;
  try {
    const res = await fetch(`/api/stream/status/${encodeURIComponent(liveStream.sessionId)}`);
    if (!res.ok) return;
    const st = await res.json();
    liveStream.readyChunks = st.readyChunks || 0;
    liveStream.bufferedSec = st.bufferedSec || 0;
    liveStream.bufferedPct = st.bufferedPct || 0;
    liveStream.videoReady = !!st.videoReady;
    liveStream.done = !!st.done;

    if (els.seekBufferFill) els.seekBufferFill.style.width = `${liveStream.bufferedPct}%`;
    if (els.streamBufferBadge) {
      els.streamBufferBadge.style.display = "inline-flex";
      els.streamBufferBadge.textContent = st.done
        ? `Bufor 5.1.2: 100% (${fmtTime(liveStream.duration)})`
        : `Bufor 5.1.2: ${fmtTime(liveStream.bufferedSec)} / ${fmtTime(liveStream.duration)} (${liveStream.bufferedPct}%)`;
    }

    if (st.error) {
      els.statusText.textContent = `Błąd strumienia: ${st.error}`;
      stopLiveStream(false);
      return;
    }

    if (!liveStream.videoBound && liveStream.readyChunks >= 1 && (!st.hasVideo || liveStream.videoReady)) {
      liveStream.videoBound = true;
      if (st.hasVideo) {
        els.video.src = `/api/stream/video/${encodeURIComponent(liveStream.sessionId)}`;
        els.video.muted = true;
        els.video.load();
      }
      els.overlay.classList.add("hidden");
      els.playBtn.disabled = false;
      els.seekBar.disabled = false;
      els.fullscreenBtn.disabled = !st.hasVideo;
      els.statusText.textContent = `Gotowe do odtwarzania na żywo (5.1.2): ${liveStream.title} — buforowanie w tle...`;
      fetchDecodedChunk(0).catch(() => {});
    }

    if (st.done && liveStream.pollTimer) {
      clearInterval(liveStream.pollTimer);
      liveStream.pollTimer = null;
    }
  } catch (_) {}
}

async function openLiveMp4Stream(optionalPath = "") {
  try {
    pauseAll();
    stopLiveStream(true);
    els.statusText.textContent = "Wybierz zwykły plik MP4 / MKV na dysku (buforowanie 5.1.2 jak YouTube)...";
    const res = await fetch("/api/stream/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(optionalPath ? { path: optionalPath } : {}),
    });
    const data = await res.json();
    if (data.cancelled) {
      els.statusText.textContent = "Anulowano wybór pliku.";
      return;
    }
    if (!res.ok || !data.ok) {
      els.statusText.textContent = `Błąd: ${data.error || "Nie udało się otworzyć pliku."}`;
      return;
    }
    liveStream.active = true;
    liveStream.sessionId = data.sessionId;
    liveStream.title = data.title || data.filename;
    liveStream.duration = data.duration || 0;
    liveStream.chunkSec = data.chunkSec || 10.0;
    liveStream.totalChunks = data.totalChunks || 1;
    liveStream.readyChunks = data.readyChunks || 0;
    liveStream.bufferedSec = data.bufferedSec || 0;
    liveStream.bufferedPct = data.bufferedPct || 0;
    liveStream.videoReady = !!data.videoReady;
    liveStream.videoBound = false;

    state.duration = liveStream.duration;
    state.loadedFilename = data.filename;
    state.loadedManifest = { title: liveStream.title, hasVideo: data.hasVideo, duration: liveStream.duration };
    els.seekBar.max = liveStream.duration;
    els.seekBar.value = 0;
    updateTimeDisplay(0, liveStream.duration);
    if (els.seekBufferFill) els.seekBufferFill.style.width = `${liveStream.bufferedPct}%`;
    if (els.streamBufferBadge) {
      els.streamBufferBadge.style.display = "inline-flex";
      els.streamBufferBadge.textContent = "Bufor 5.1.2: 0%";
    }
    els.statusText.textContent = `Buforowanie 5.1.2 na żywo: ${liveStream.title}... (pierwszy segment za ~1-2 s)`;
    liveStream.pollTimer = setInterval(pollLiveStreamStatus, 450);
    await pollLiveStreamStatus();
  } catch (err) {
    els.statusText.textContent = `Błąd strumieniowania: ${err.message}`;
  }
}

window.openLiveMp4Stream = openLiveMp4Stream;

// Sync timeline for YouTube-style live stream
setInterval(() => {
  if (!liveStream.active || !state.isPlaying) return;
  const t = liveStream.videoBound ? (els.video.currentTime || 0) : parseFloat(els.seekBar.value) || 0;
  els.seekBar.value = t;
  updateTimeDisplay(t, liveStream.duration);
}, 200);

// ------------------------------------------------------------
// 4. Built-in 3D Headphone Test (8 speakers + Overhead Flyover)
// ------------------------------------------------------------
function playSpeakerPing(spk) {
  if (state.outputMode === "cinema") {
    els.statusText.textContent = `🔊 Wysyłam ton testowy na fizyczny głośnik: ${spk}...`;
    fetch("/api/cinema/test-speaker", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ speaker: spk }),
    })
      .then((r) => r.json())
      .then((d) => {
        els.statusText.textContent = d.ok ? `🔊 ${d.status}` : `❌ ${d.error}`;
      })
      .catch((e) => {
        els.statusText.textContent = `❌ Błąd testu głośnika: ${e.message}`;
      });
    return;
  }

  const ctx = ensureAudioContext();
  const now = ctx.currentTime;
  const dur = 0.65;

  if (spk === "LFE") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(65, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + dur);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.7, now + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(state.gains.LFE);
    osc.start(now);
    osc.stop(now + dur + 0.05);
    els.statusText.textContent = "Test głośnika 3D: SUB (Bas)";
    return;
  }

  // Broadband pink-ish noise burst (4-14 kHz rich!) — essential for HRTF elevation perception!
  const bufLen = Math.floor(ctx.sampleRate * dur);
  const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < bufLen; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + white * 0.029;
    b1 = 0.985 * b1 + white * 0.032;
    b2 = 0.950 * b2 + white * 0.048;
    const env = Math.sin(Math.PI * (i / bufLen));
    data[i] = (b0 + b1 + b2 + white * 0.18) * env * 0.7;
  }

  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const g = ctx.createGain();
  g.gain.value = 0.55;
  src.connect(g);
  g.connect(state.gains[spk]);
  src.start(now);

  els.statusText.textContent = `Test głośnika 3D (szum szerokopasmowy HRTF): ${spk}`;
}

function playOverheadFlyover() {
  const ctx = ensureAudioContext();
  const now = ctx.currentTime;
  const dur = 3.2;

  const osc = ctx.createOscillator();
  const lfo = ctx.createOscillator();
  const lfoGain = ctx.createGain();
  const env = ctx.createGain();
  const panner = ctx.createPanner();

  panner.panningModel = "HRTF";
  panner.distanceModel = "inverse";
  panner.refDistance = 1.2;

  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(160, now);
  osc.frequency.linearRampToValueAtTime(220, now + dur * 0.5);
  osc.frequency.linearRampToValueAtTime(130, now + dur);

  lfo.frequency.value = 12;
  lfoGain.gain.value = 0.25;
  lfo.connect(lfoGain);

  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(650, now);
  filter.frequency.linearRampToValueAtTime(1400, now + dur * 0.5);
  filter.frequency.linearRampToValueAtTime(550, now + dur);
  filter.Q.value = 1.5;

  env.gain.setValueAtTime(0.001, now);
  env.gain.linearRampToValueAtTime(0.45, now + 0.4);
  env.gain.linearRampToValueAtTime(0.45, now + dur - 0.5);
  env.gain.exponentialRampToValueAtTime(0.001, now + dur);

  // Animate 3D trajectory: behind -> directly overhead (+Y) -> front
  panner.positionX.setValueAtTime(-0.6, now);
  panner.positionX.linearRampToValueAtTime(0.6, now + dur);

  panner.positionY.setValueAtTime(0.1, now);
  panner.positionY.linearRampToValueAtTime(state.room.height - 0.9, now + dur * 0.5);
  panner.positionY.linearRampToValueAtTime(0.1, now + dur);

  panner.positionZ.setValueAtTime(2.5, now);
  panner.positionZ.linearRampToValueAtTime(-2.5, now + dur);

  osc.connect(filter);
  filter.connect(env);
  lfoGain.connect(env.gain);
  env.connect(panner);
  panner.connect(state.spatialBus);

  osc.start(now);
  lfo.start(now);
  osc.stop(now + dur + 0.05);
  lfo.stop(now + dur + 0.05);

  els.statusText.textContent = "🚁 Przelot 3D: zza pleców -> nad głową -> przed Ciebie!";
}

// ------------------------------------------------------------
// 5. Optional Sims-Style 2D Room Canvas
// ------------------------------------------------------------
function drawRoom() {
  const c = els.roomCanvas;
  const g = c.getContext("2d");
  const pad = 26;
  const rw = c.width - pad * 2;
  const rh = c.height - pad * 2;

  g.clearRect(0, 0, c.width, c.height);

  // Room floor grid (Fluent Dark Studio)
  g.fillStyle = "#191919";
  g.strokeStyle = "#3f3f46";
  g.lineWidth = 1.5;
  g.fillRect(pad, pad, rw, rh);

  g.strokeStyle = "rgba(255, 255, 255, 0.05)";
  g.lineWidth = 1;
  const cols = Math.round(state.room.width * 2);
  const rows = Math.round(state.room.depth * 2);
  for (let i = 1; i < cols; i++) {
    const x = pad + (rw * i) / cols;
    g.beginPath(); g.moveTo(x, pad); g.lineTo(x, pad + rh); g.stroke();
  }
  for (let j = 1; j < rows; j++) {
    const y = pad + (rh * j) / rows;
    g.beginPath(); g.moveTo(pad, y); g.lineTo(pad + rw, y); g.stroke();
  }

  g.strokeStyle = "#3f3f46";
  g.lineWidth = 1.5;
  g.strokeRect(pad, pad, rw, rh);

  // TV on front wall
  g.fillStyle = "#52525b";
  g.fillRect(pad + rw * 0.36, pad + 3, rw * 0.28, 6);
  g.fillStyle = "#9d9d9d";
  g.font = "600 10px 'Segoe UI Variable', sans-serif";
  g.textAlign = "center";
  g.fillText("TV / EKRAN", pad + rw * 0.5, pad - 8);

  // Speakers
  const spks = [
    { name: "FL", nx: 0.16, nz: 0.12, col: "#60cdff" },
    { name: "C", nx: 0.50, nz: 0.10, col: "#60cdff" },
    { name: "FR", nx: 0.84, nz: 0.12, col: "#60cdff" },
    { name: "SL", nx: 0.24, nz: 0.94, col: "#9cdcfe" },
    { name: "SR", nx: 0.76, nz: 0.94, col: "#9cdcfe" },
    { name: "TopL", nx: 0.14, nz: 0.48, col: "#c586c0" },
    { name: "TopR", nx: 0.86, nz: 0.48, col: "#c586c0" },
  ];

  for (const s of spks) {
    const x = pad + s.nx * rw;
    const y = pad + s.nz * rh;
    g.fillStyle = s.col;
    g.beginPath();
    g.arc(x, y, s.name.startsWith("Top") ? 7 : 5.5, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#e5e5e5";
    g.font = "600 10px 'Segoe UI Variable', sans-serif";
    g.fillText(s.name, x, y - 10);
  }

  // Draggable Sofa (listener)
  const sx = pad + state.room.listenerX * rw;
  const sy = pad + state.room.listenerZ * rh;
  g.fillStyle = "#262626";
  g.strokeStyle = "#4ec9b0";
  g.lineWidth = 1.8;
  g.beginPath();
  g.roundRect(sx - 28, sy - 14, 56, 28, 6);
  g.fill();
  g.stroke();

  g.fillStyle = "#4ec9b0";
  g.font = "600 10px 'Segoe UI Variable', sans-serif";
  g.fillText("KANAPA", sx, sy + 4);
}

let draggingSofa = false;
function moveSofaFromPointer(e) {
  const rect = els.roomCanvas.getBoundingClientRect();
  const pad = 26;
  const scaleX = els.roomCanvas.width / rect.width;
  const scaleY = els.roomCanvas.height / rect.height;
  const cx = (e.clientX - rect.left) * scaleX;
  const cy = (e.clientY - rect.top) * scaleY;
  const nx = Math.max(0.15, Math.min(0.85, (cx - pad) / (els.roomCanvas.width - pad * 2)));
  const nz = Math.max(0.22, Math.min(0.88, (cy - pad) / (els.roomCanvas.height - pad * 2)));
  state.room.listenerX = nx;
  state.room.listenerZ = nz;
  drawRoom();
  updateSpatialPositions();
}

els.roomCanvas.addEventListener("pointerdown", (e) => {
  draggingSofa = true;
  els.roomCanvas.setPointerCapture(e.pointerId);
  moveSofaFromPointer(e);
});
els.roomCanvas.addEventListener("pointermove", (e) => {
  if (draggingSofa) moveSofaFromPointer(e);
});
els.roomCanvas.addEventListener("pointerup", () => {
  draggingSofa = false;
});

// ------------------------------------------------------------
// 6. UI Events & Library Fetch
// ------------------------------------------------------------
els.playBtn.addEventListener("click", () => {
  if (state.isPlaying) pauseAll();
  else playAll();
});

els.seekBar.addEventListener("input", () => {
  seekAll(parseFloat(els.seekBar.value));
});

els.mode3dBtn.addEventListener("click", () => {
  state.mode3D = !state.mode3D;
  els.mode3dBtn.textContent = state.mode3D ? "🎧 Atmos 3D: WŁ" : "🎧 Zwykłe Stereo";
  els.mode3dBtn.classList.toggle("active", state.mode3D);
  updateSpatialPositions();
});

els.heightBtn.addEventListener("click", () => {
  state.heightEnabled = !state.heightEnabled;
  els.heightBtn.textContent = state.heightEnabled ? "⬆ Górne kanały: WŁ" : "⬆ Górne kanały: WYŁ";
  els.heightBtn.classList.toggle("height-active", state.heightEnabled);
  updateSpatialPositions();
});

els.soloHeightBtn.addEventListener("click", () => {
  state.soloHeight = !state.soloHeight;
  els.soloHeightBtn.textContent = state.soloHeight ? "🎯 Tylko góra: WŁ" : "🎯 Tylko góra (SOLO)";
  els.soloHeightBtn.classList.toggle("height-active", state.soloHeight);
  updateSpatialPositions();
});

els.heightBoost.addEventListener("input", () => {
  state.heightBoostDb = parseInt(els.heightBoost.value, 10);
  els.heightBoostVal.textContent = `+${state.heightBoostDb} dB`;
  updateSpatialPositions();
});

els.reverbBtn.addEventListener("click", () => {
  state.reverbEnabled = !state.reverbEnabled;
  els.reverbBtn.textContent = state.reverbEnabled ? "🏠 Pogłos kina: WŁ" : "🏠 Pogłos kina: WYŁ";
  els.reverbBtn.classList.toggle("active", state.reverbEnabled);
  updateSpatialPositions();
});

els.fullscreenBtn.addEventListener("click", () => {
  const v = els.video;
  if (v.requestFullscreen) v.requestFullscreen().catch(() => {});
  else if (v.webkitRequestFullscreen) v.webkitRequestFullscreen();
  else if (v.webkitEnterFullscreen) v.webkitEnterFullscreen();
});

if (els.openLiveMp4Btn) {
  els.openLiveMp4Btn.addEventListener("click", () => openLiveMp4Stream(""));
}

els.localFileInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) loadFromLocalFile(file);
});

document.querySelectorAll("[data-spk]").forEach((btn) => {
  btn.addEventListener("click", () => playSpeakerPing(btn.dataset.spk));
});
els.flyoverBtn.addEventListener("click", playOverheadFlyover);

function syncRoomSliders() {
  state.room.width = parseFloat(els.roomW.value);
  state.room.depth = parseFloat(els.roomD.value);
  state.room.height = parseFloat(els.roomH.value);
  state.room.wallType = els.wallType.value;
  els.wVal.textContent = `${state.room.width.toFixed(1)} m`;
  els.dVal.textContent = `${state.room.depth.toFixed(1)} m`;
  els.hVal.textContent = `${state.room.height.toFixed(1)} m`;
  drawRoom();
  rebuildRoomImpulse();
}

[els.roomW, els.roomD, els.roomH, els.wallType].forEach((el) => {
  el.addEventListener("input", syncRoomSliders);
});

els.resetRoomBtn.addEventListener("click", () => {
  state.room = { ...DEFAULT_ROOM };
  els.roomW.value = DEFAULT_ROOM.width;
  els.roomD.value = DEFAULT_ROOM.depth;
  els.roomH.value = DEFAULT_ROOM.height;
  els.wallType.value = DEFAULT_ROOM.wallType;
  syncRoomSliders();
});

async function compressLibraryItem(filename) {
  const chosenMode = els.pcVideoModeSelect ? els.pcVideoModeSelect.value : "h264_compact";
  const effectiveMode = chosenMode === "copy" ? "h264_compact" : chosenMode;
  try {
    els.convertBanner.textContent = `Uruchamianie kompresji GPU NVENC (${effectiveMode}) dla: ${filename}...`;
    const res = await fetch("/api/library/compress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename, videoMode: effectiveMode }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      els.convertBanner.textContent = `Błąd kompresji: ${data.error || "Nie udało się uruchomić zadania."}`;
      return;
    }
    els.pickPcMovieBtn.disabled = true;
    els.convertBanner.textContent = `Kompresja GPU NVENC w toku: ${data.filename} (${data.videoMode}) — dźwięk 5.1.2 pozostaje w 100% nietknięty...`;
    if (!convertPollTimer) {
      convertPollTimer = setInterval(pollConvertStatus, 1200);
    }
  } catch (err) {
    els.convertBanner.textContent = `Błąd połączenia z serwerem PC: ${err.message}`;
  }
}

async function refreshAndroidGdriveLibrary(folderOverride = "") {
  const proxyBase = getAndroidGdriveProxyUrl();
  if (!proxyBase) return { ok: false, count: 0 };
  const folderUrl = (folderOverride || localStorage.getItem("myatmos_gdrive_url") || "").trim();
  const q = folderUrl ? `?folder=${encodeURIComponent(folderUrl)}` : "";
  const res = await fetch(`${proxyBase}/gdrive/list${q}`);
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const items = data.movies || [];
  if (!items.length) {
    els.libraryList.innerHTML = `<div class="hint">Brak filmów (.myatmos / MP4 / MKV) w tym folderze Dysku Google. Upewnij się, że folder ma udostępnianie „Każdy mający link”.</div>`;
    return { ok: true, count: 0 };
  }
  els.libraryList.innerHTML = "";
  els.libraryList.classList.add("nf-grid");
  for (const item of items) {
    const card = document.createElement("div");
    card.className = "nf-card";
    const displayTitle = (item.title || item.filename || "").replace(/[._]+/g, " ");
    const isAtmos = item.isMyAtmos !== false && String(item.filename || "").toLowerCase().endsWith(".myatmos");
    const badgeTxt = isAtmos ? "Dysk Google • 5.1.2" : "Dysk Google • Plik";
    card.innerHTML = `
      <div class="nf-thumb-wrap">
        <div class="nf-thumb-fallback">${isAtmos ? "5.1.2" : "MEDIA"}</div>
        <span class="nf-badge">${badgeTxt}</span>
        <div class="nf-play-overlay"><span class="nf-play-circle">▶</span></div>
      </div>
      <div class="nf-card-body">
        <div class="nf-card-title" title="${escapeHtml(item.filename)}">${escapeHtml(displayTitle)}</div>
        <div class="nf-card-meta">
          <span>${isAtmos ? "Stream 5.1.2" : "Do pobrania"}</span>
          <div class="nf-card-actions">
            <button type="button" class="dl-gd-btn nf-mini-btn">Pobierz</button>
            ${isAtmos ? `<button type="button" class="primary play-gd-btn nf-mini-btn">▶ Graj</button>` : ""}
          </div>
        </div>
      </div>
    `;
    const playAction = () => {
      if (isAtmos) {
        loadFromGdriveProxy(item.id, item.filename);
      } else if (item.downloadUrl) {
        if (window.MyAtmosAndroid && typeof window.MyAtmosAndroid.downloadFromDrive === "function") {
          window.MyAtmosAndroid.downloadFromDrive(item.downloadUrl, item.filename);
        } else {
          window.open(item.downloadUrl, "_blank", "noopener");
        }
      }
    };
    card.querySelector(".nf-thumb-wrap").addEventListener("click", playAction);
    const playBtn = card.querySelector(".play-gd-btn");
    if (playBtn) {
      playBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        playAction();
      });
    }
    const dlBtn = card.querySelector(".dl-gd-btn");
    if (dlBtn) {
      dlBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (item.downloadUrl) {
          if (window.MyAtmosAndroid && typeof window.MyAtmosAndroid.downloadFromDrive === "function") {
            window.MyAtmosAndroid.downloadFromDrive(item.downloadUrl, item.filename);
          } else {
            window.open(item.downloadUrl, "_blank", "noopener");
          }
        }
      });
    }
    els.libraryList.appendChild(card);
  }
  return { ok: true, count: items.length };
}
window.refreshAndroidGdriveLibrary = refreshAndroidGdriveLibrary;

async function refreshLibrary() {
  if (getAndroidGdriveProxyUrl()) {
    try {
      await refreshAndroidGdriveLibrary();
      return;
    } catch (err) {
      els.libraryList.innerHTML = `<div class="hint">Dysk Google: ${escapeHtml(err.message)}. Wklej link do udostępnionego folderu w <strong>Ustawienia → Chmura</strong> albo użyj „Otwórz .myatmos...”.</div>`;
      return;
    }
  }
  try {
    const res = await fetch("/api/library");
    if (!res.ok) throw new Error();
    const items = await res.json();
    if (!items.length) {
      els.libraryList.innerHTML = `<div class="hint">Brak plików w folderze <code>library/</code>. Uruchom <code>python convert.py --demo</code> lub skonwertuj film z dysku.</div>`;
      return;
    }
    els.libraryList.innerHTML = "";
    els.libraryList.classList.add("nf-grid");
    for (const item of items) {
      const card = document.createElement("div");
      card.className = "nf-card";
      const displayTitle = item.cleanTitle || item.title || item.filename;
      const vTag = item.videoMode ? ` • ${escapeHtml(item.videoMode)}` : "";
      const thumbHtml = item.thumbUrl
        ? `<img class="nf-thumb-img" loading="lazy" src="${escapeHtml(item.thumbUrl)}" alt="${escapeHtml(displayTitle)}" onerror="this.style.display='none'" />`
        : "";
      const compressBtnHtml = item.hasVideo !== false
        ? `<button type="button" class="compress-gpu-btn nf-mini-btn" title="Skompresuj obraz GPU NVENC bez ruszania 8 kanałów audio 5.1.2">GPU</button>`
        : "";
      card.innerHTML = `
        <div class="nf-thumb-wrap">
          ${thumbHtml}
          <div class="nf-thumb-fallback">5.1.2</div>
          <span class="nf-badge">5.1.2</span>
          <div class="nf-play-overlay"><span class="nf-play-circle">▶</span></div>
        </div>
        <div class="nf-card-body">
          <div class="nf-card-title" title="${escapeHtml(item.filename)}">${escapeHtml(displayTitle)}</div>
          <div class="nf-card-meta">
            <span>${escapeHtml(item.sizeMB)} MB${vTag}</span>
            <div class="nf-card-actions">
              ${compressBtnHtml}
              <button type="button" class="primary load-lib-btn nf-mini-btn">▶ Graj</button>
            </div>
          </div>
        </div>
      `;
      card.querySelector(".nf-thumb-wrap").addEventListener("click", () => {
        window._antsonicCurrentMovie = item.filename;
        loadFromServer(item.filename);
      });
      card.querySelector(".load-lib-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        window._antsonicCurrentMovie = item.filename;
        loadFromServer(item.filename);
      });
      const compBtn = card.querySelector(".compress-gpu-btn");
      if (compBtn) {
        compBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          compressLibraryItem(item.filename);
        });
      }
      els.libraryList.appendChild(card);
    }
  } catch (_) {
    els.libraryList.innerHTML = `<div class="hint">Tryb lokalny (bez serwera PC) — użyj przycisku „Otwórz plik z urządzenia...”.</div>`;
  }
}

async function fetchServerInfo() {
  try {
    const res = await fetch("/api/info");
    if (!res.ok) return;
    const info = await res.json();
    const ebuLine = info.ebuAdmActive
      ? `<strong style="color:#6ccb5f;">AKTYWNY</strong> (oadec ADM BWF → EBU ADM Renderer 2+5+0 + prawdziwe obiekty 3D w Podglądzie)`
      : `<span style="color:var(--text-muted);">Wyłączony</span> (działa wbudowany <strong>oadec 5.1.2</strong>)`;
    const cvPill = document.getElementById("cvDecoderPill");
    if (cvPill) {
      cvPill.textContent = info.ebuAdmActive ? "oadec + EBU ADM 3D (Aktywny)" : (info.cavernTool || "oadec 5.1.2 / FFmpeg");
    }
    // Auto-select fast "copy" (no re-encode) on older PCs/laptops without NVIDIA NVENC!
    if (els.pcVideoModeSelect && !els.pcVideoModeSelect.dataset.userPicked && info.recommendedVideoMode) {
      els.pcVideoModeSelect.value = info.recommendedVideoMode;
    }
    const gpuLine = info.nvencReady
      ? `<strong style="color:#6ccb5f;">NVIDIA NVENC</strong> (sprzętowa kompresja GPU)`
      : `<strong style="color:#60cdff;">Tryb lekki CPU</strong> (brak NVENC → domyślnie Oryginał 1:1 bez obciążania procesora)`;
    els.convertBanner.innerHTML =
      `<div style="display:flex; flex-direction:column; gap:3px; padding:8px 10px; background:var(--bg-input); border:1px solid var(--border); border-radius:5px;">` +
      `<div><strong>Silnik Atmos:</strong> ${escapeHtml(info.cavernTool || "FFmpeg 5.1.2")} • <strong>Wideo:</strong> ${gpuLine}</div>` +
      `<div><strong>EBU ADM 3D:</strong> ${ebuLine}</div>` +
      `<div><strong>Obsługiwane formaty:</strong> TrueHD Atmos, E-AC-3 JOC, AC-3, DTS / DTS-HD, AAC, FLAC, Stereo (każdy MKV / MP4) • Wi-Fi: <code>${escapeHtml(info.lanUrl)}</code></div>` +
      `</div>`;
  } catch (_) {}
}

function setConvertProgressUI(visible, pct, stageText) {
  const wrap = document.getElementById("convertProgressWrap");
  const bar = document.getElementById("convertProgressBar");
  const pctEl = document.getElementById("convertProgressPct");
  const stageEl = document.getElementById("convertProgressStage");
  if (!wrap) return;
  if (!visible) {
    wrap.style.display = "none";
    return;
  }
  const p = Math.max(0, Math.min(100, Math.round(Number(pct || 0))));
  wrap.style.display = "block";
  if (bar) bar.style.width = `${p}%`;
  if (pctEl) pctEl.textContent = `${p}%`;
  if (stageEl && stageText) stageEl.textContent = stageText;
}

let convertPollTimer = null;
async function pollConvertStatus() {
  try {
    const res = await fetch("/api/convert-status");
    if (!res.ok) return;
    const st = await res.json();
    const stPill = document.getElementById("cvStatusPill");
    if (st.busy) {
      els.pickPcMovieBtn.disabled = true;
      const pct = Number.isFinite(Number(st.progress)) ? Number(st.progress) : 15;
      if (stPill) stPill.textContent = `Konwertowanie ${Math.round(pct)}%`;
      setConvertProgressUI(true, pct, `${st.filename ? st.filename + " — " : ""}${st.stage || "Przetwarzanie..."}`);
      els.convertBanner.textContent = `Przetwarzanie: ${st.filename} — ${st.stage}`;
    } else {
      els.pickPcMovieBtn.disabled = false;
      if (convertPollTimer) {
        clearInterval(convertPollTimer);
        convertPollTimer = null;
      }
      if (st.error) {
        if (stPill) stPill.textContent = "Błąd";
        setConvertProgressUI(false, 0, "");
        els.convertBanner.textContent = `Błąd: ${st.error}`;
      } else if (st.lastOutput) {
        if (stPill) stPill.textContent = "Gotowe";
        setConvertProgressUI(true, 100, st.stage || `Gotowe: ${st.lastOutput}`);
        els.convertBanner.textContent = st.stage || `Gotowe: ${st.lastOutput}`;
        await refreshLibrary();
        if (st.channelActivity && typeof window.applyConverter8ChAnalysis === "function") {
          window.applyConverter8ChAnalysis(st.channelActivity);
        }
        if (typeof window.initConverterTab === "function") {
          window.initConverterTab();
        }
      }
    }
  } catch (_) {}
}

els.pickPcMovieBtn.addEventListener("click", async () => {
  const stPill = document.getElementById("cvStatusPill");
  const prevText = els.pickPcMovieBtn.textContent;
  try {
    const videoMode = els.pcVideoModeSelect ? els.pcVideoModeSelect.value : "copy";
    els.pickPcMovieBtn.disabled = true;
    els.pickPcMovieBtn.textContent = "Wybieranie pliku...";
    if (stPill) stPill.textContent = "Wybieranie pliku...";
    els.convertBanner.textContent = "Otwieranie okna wyboru pliku na komputerze...";

    let data = null;
    if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.pick_movie_file === "function") {
      const picked = await window.pywebview.api.pick_movie_file();
      if (picked && picked.cancelled) {
        els.pickPcMovieBtn.disabled = false;
        els.pickPcMovieBtn.textContent = prevText;
        if (stPill) stPill.textContent = "Gotowy";
        fetchServerInfo();
        return;
      }
      if (!picked || !picked.ok || !picked.path) {
        throw new Error((picked && picked.error) || "Nie udało się otworzyć okna wyboru pliku.");
      }
      const postConvert = () => fetch("/api/convert-path", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: picked.path, videoMode }),
      });
      let res;
      try {
        res = await postConvert();
      } catch (netErr) {
        // Auto-restart local server if it was stopped, then retry once
        if (typeof window.pywebview.api.ensure_server_running === "function") {
          els.convertBanner.textContent = "Uruchamianie lokalnego serwera AntSonic...";
          await window.pywebview.api.ensure_server_running();
          res = await postConvert();
        } else {
          throw netErr;
        }
      }
      data = await res.json();
    } else {
      const res = await fetch("/api/pick-and-convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoMode }),
      });
      data = await res.json();
    }

    if (data.cancelled) {
      els.pickPcMovieBtn.disabled = false;
      els.pickPcMovieBtn.textContent = prevText;
      if (stPill) stPill.textContent = "Gotowy";
      fetchServerInfo();
      return;
    }
    if (!data.ok) {
      els.pickPcMovieBtn.disabled = false;
      els.pickPcMovieBtn.textContent = prevText;
      if (stPill) stPill.textContent = "Błąd";
      els.convertBanner.textContent = data.error || "Nie udało się uruchomić konwersji.";
      return;
    }
    els.pickPcMovieBtn.textContent = prevText;
    if (stPill) stPill.textContent = "Konwertowanie 3%";
    setConvertProgressUI(true, 3, `${data.filename} — uruchamianie konwersji 5.1.2...`);
    els.convertBanner.textContent = `Przetwarzanie: ${data.filename} (tryb wideo: ${data.videoMode})...`;
    if (!convertPollTimer) {
      convertPollTimer = setInterval(pollConvertStatus, 1000);
    }
  } catch (err) {
    els.pickPcMovieBtn.disabled = false;
    els.pickPcMovieBtn.textContent = prevText;
    if (stPill) stPill.textContent = "Błąd";
    els.convertBanner.textContent = `Błąd wybierania pliku: ${err.message || "Upewnij się, że serwer PC działa."}`;
  }
});

// ------------------------------------------------------------
// 7. Cinema DIY 5.1.2 (Optical AC-3 + Overhead Amp + Auto-Calibration)
// ------------------------------------------------------------
async function loadFileIntoCinemaEngine(filename) {
  els.statusText.textContent = `🔊 Przygotowuję ${filename} dla wyjścia Optical 5.1 + Góra...`;
  const res = await fetch("/api/cinema/load", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  const data = await res.json();
  els.statusText.textContent = data.ok ? `🔊 ${data.status}` : `❌ ${data.error}`;
}

async function refreshCinemaDevices() {
  try {
    const res = await fetch("/api/cinema/devices");
    if (!res.ok) return;
    const data = await res.json();
    const devs = data.devices || [];
    const cfg = data.config || {};

    els.opticalDevSelect.innerHTML = "";
    els.heightDevSelect.innerHTML = `<option value="">-- Brak (tylko 5.1 Optical) --</option>`;

    for (const d of devs) {
      const label = `[${d.id}] ${d.name} (${d.channels}ch)`;
      const opt1 = document.createElement("option");
      opt1.value = d.id;
      opt1.textContent = d.isDefaultSpdif ? `⭐ ${label}` : label;
      if (cfg.opticalDeviceId === d.id) opt1.selected = true;
      els.opticalDevSelect.appendChild(opt1);

      const opt2 = document.createElement("option");
      opt2.value = d.id;
      opt2.textContent = label;
      if (cfg.heightDeviceId === d.id) opt2.selected = true;
      els.heightDevSelect.appendChild(opt2);
    }

    const mics = data.mics || [];
    els.pcMicSelect.innerHTML = "";
    if (!mics.length) {
      els.pcMicSelect.innerHTML = `<option value="">Brak wykrytego mikrofonu PC</option>`;
    } else {
      for (const m of mics) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = `🎙️ [${m.id}] ${m.name}`;
        if (m.isDefault) opt.selected = true;
        els.pcMicSelect.appendChild(opt);
      }
    }

    const delayMs = cfg.heightDelayMs ?? 35;
    const gainDb = cfg.heightGainDb ?? 0;
    els.hwDelaySlider.value = delayMs;
    els.hwDelayVal.textContent = `${delayMs >= 0 ? "+" : ""}${delayMs} ms`;
    els.hwGainSlider.value = gainDb;
    els.hwGainVal.textContent = `${gainDb >= 0 ? "+" : ""}${Number(gainDb).toFixed(1)} dB`;
    if (cfg.lastMeasureInfo) {
      els.calStatusText.textContent = `✅ Ostatnia kalibracja: ${cfg.lastMeasureInfo}`;
    }
  } catch (_) {}
}

async function saveCinemaConfig() {
  const payload = {
    opticalDeviceId: parseInt(els.opticalDevSelect.value, 10),
    heightDeviceId: els.heightDevSelect.value === "" ? "" : parseInt(els.heightDevSelect.value, 10),
    heightDelayMs: parseFloat(els.hwDelaySlider.value),
    heightGainDb: parseFloat(els.hwGainSlider.value),
  };
  els.hwDelayVal.textContent = `${payload.heightDelayMs >= 0 ? "+" : ""}${payload.heightDelayMs} ms`;
  els.hwGainVal.textContent = `${payload.heightGainDb >= 0 ? "+" : ""}${payload.heightGainDb.toFixed(1)} dB`;
  await fetch("/api/cinema/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

function setOutputMode(mode) {
  pauseAll();
  state.outputMode = mode;
  const isCinema = mode === "cinema";
  els.tabHeadphonesBtn.classList.toggle("active", !isCinema);
  els.tabCinemaBtn.classList.toggle("active", isCinema);
  els.cinemaPanel.style.display = isCinema ? "block" : "none";
  if (isCinema) {
    refreshCinemaDevices();
    refreshLiveSources();
    if (state.loadedFilename) {
      loadFileIntoCinemaEngine(state.loadedFilename);
    }
  }
}

async function refreshLiveSources() {
  try {
    const res = await fetch("/api/live/status");
    if (!res.ok) return;
    const data = await res.json();
    const prevVal = els.liveSourceSelect.value;
    els.liveSourceSelect.innerHTML = "";
    for (const d of data.devices || []) {
      const opt = document.createElement("option");
      opt.value = d.index;
      opt.textContent = `[${d.index}] ${d.name} (${d.channels}ch, ${d.sampleRate} Hz)`;
      if (String(d.index) === prevVal) opt.selected = true;
      els.liveSourceSelect.appendChild(opt);
    }
    els.liveStartBtn.disabled = !!data.running;
    els.liveStopBtn.disabled = !data.running;
    if (data.running) {
      els.liveStatusText.textContent = data.status;
    }
  } catch (_) {}
}

els.liveStartBtn.addEventListener("click", async () => {
  const idx = parseInt(els.liveSourceSelect.value, 10);
  if (isNaN(idx)) return;
  els.liveStatusText.textContent = "⏳ Uruchamiam przechwytywanie WASAPI Loopback -> Optical 5.1 + Góra...";
  try {
    const res = await fetch("/api/live/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loopbackIndex: idx }),
    });
    const data = await res.json();
    if (!data.ok) {
      els.liveStatusText.textContent = `❌ ${data.error}`;
      return;
    }
    els.liveStartBtn.disabled = true;
    els.liveStopBtn.disabled = false;
    els.liveStatusText.textContent = data.status;
  } catch (err) {
    els.liveStatusText.textContent = `❌ Błąd: ${err.message}`;
  }
});

els.liveStopBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/live/stop", { method: "POST" });
    const data = await res.json();
    els.liveStartBtn.disabled = false;
    els.liveStopBtn.disabled = true;
    els.liveStatusText.textContent = data.status || "Zatrzymano przechwytywanie na żywo.";
  } catch (_) {}
});

els.tabHeadphonesBtn.addEventListener("click", () => setOutputMode("headphones"));
els.tabCinemaBtn.addEventListener("click", () => setOutputMode("cinema"));
els.refreshDevicesBtn.addEventListener("click", refreshCinemaDevices);
els.playLiveAtmosBtn.addEventListener("click", async () => {
  els.statusText.textContent = "📂 Wybierz film MKV/MP4 (DDP 5.1 Atmos) do odtworzenia NA ŻYWO...";
  try {
    const res = await fetch("/api/cinema/play-live-file", { method: "POST" });
    const data = await res.json();
    if (data.cancelled) {
      els.statusText.textContent = "Anulowano wybór filmu.";
      return;
    }
    if (!data.ok) {
      els.statusText.textContent = `❌ ${data.error}`;
      return;
    }
    els.statusText.textContent = `⚡ Dekoduję i uruchamiam NA ŻYWO (5.1.2 Optical + Góra): ${data.filename}...`;
  } catch (err) {
    els.statusText.textContent = `❌ Błąd: ${err.message}`;
  }
});
els.opticalDevSelect.addEventListener("change", saveCinemaConfig);
els.heightDevSelect.addEventListener("change", saveCinemaConfig);
els.hwDelaySlider.addEventListener("input", saveCinemaConfig);
els.hwGainSlider.addEventListener("input", saveCinemaConfig);

els.calPcMicBtn.addEventListener("click", async () => {
  const micId = parseInt(els.pcMicSelect.value, 10);
  if (isNaN(micId)) {
    els.calStatusText.textContent = "❌ Brak wybranego mikrofonu PC.";
    return;
  }
  els.calPcMicBtn.disabled = true;
  els.calStatusText.textContent = "🎙️ Nagrywam z mikrofonu PC (5 s): Bip -> 5.1 Optical -> Góra 2.0 -> Subwoofer LFE... Zachowaj ciszę!";
  try {
    const res = await fetch("/api/cinema/calibrate-pc-mic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ micDeviceId: micId }),
    });
    const data = await res.json();
    if (!data.ok) {
      els.calStatusText.textContent = `❌ ${data.error}`;
    } else {
      els.calStatusText.textContent = `✅ Auto-Kalibracja mikrofonem PC gotowa! ${data.result.info}`;
      await refreshCinemaDevices();
    }
  } catch (err) {
    els.calStatusText.textContent = `❌ Błąd kalibracji: ${err.message}`;
  } finally {
    els.calPcMicBtn.disabled = false;
  }
});

els.calPlayBtn.addEventListener("click", async () => {
  els.calStatusText.textContent = "🔊 Puszczam 2 sygnały kalibracyjne (1: Optical 5.1 -> po 1s -> 2: Góra)... Nagrywaj na dyktafonie!";
  try {
    const res = await fetch("/api/cinema/calibrate-play", { method: "POST" });
    const data = await res.json();
    if (!data.ok) {
      els.calStatusText.textContent = `❌ ${data.error}`;
    } else {
      els.calStatusText.textContent = `✅ ${data.status} — teraz zatrzymaj dyktafon i wgraj nagranie przyciskiem obok!`;
    }
  } catch (err) {
    els.calStatusText.textContent = `❌ Błąd: ${err.message}`;
  }
});

els.calUploadInput.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  els.calStatusText.textContent = `⏳ Analizuję nagranie ${file.name} (korelacja FFT)...`;
  try {
    const res = await fetch("/api/cinema/calibrate-upload", {
      method: "POST",
      headers: { "X-Filename": encodeURIComponent(file.name) },
      body: file,
    });
    const data = await res.json();
    if (!data.ok) {
      els.calStatusText.textContent = `❌ ${data.error}`;
      return;
    }
    els.calStatusText.textContent = `✅ Auto-Kalibracja gotowa! ${data.result.info}`;
    await refreshCinemaDevices();
  } catch (err) {
    els.calStatusText.textContent = `❌ Błąd analizy: ${err.message}`;
  } finally {
    e.target.value = "";
  }
});

// ------------------------------------------------------------
// 8. Interactive Top-Down Head Ear-Calibration (Personalized HRTF)
// ------------------------------------------------------------
const DIR_LABELS = {
  FL: "↖ Przód L",
  FR: "↗ Przód P",
  SL: "↙ Tył L",
  SR: "↘ Tył P",
  TopL: "⬆ Góra L",
  TopR: "⬆ Góra P",
};

function applyEarProfileToAudio() {
  const p = state.earProfile;
  saveEarProfile(p);
  if (state.audioCtx) {
    const now = state.audioCtx.currentTime;
    for (const f of state.eqFilters.topPeaks) {
      f.frequency.setTargetAtTime(p.topFreqHz, now, 0.03);
      f.gain.setTargetAtTime(p.topGainDb, now, 0.03);
    }
    for (const f of state.eqFilters.horizonNotches) {
      f.frequency.setTargetAtTime(p.horizonNotchHz, now, 0.03);
      f.gain.setTargetAtTime(p.horizonNotchDb, now, 0.03);
    }
    for (const f of state.eqFilters.rearLows) {
      f.frequency.setTargetAtTime(p.rearDampHz, now, 0.03);
    }
    updateSpatialPositions();
  }
  els.earProfileInfo.textContent =
    `Twój profil uszu: Góra ${p.topFreqHz} Hz (+${p.topGainDb.toFixed(1)} dB) • ` +
    `Poziom oczu ${p.horizonNotchHz} Hz (${p.horizonNotchDb.toFixed(1)} dB) • ` +
    `Tył ${p.rearDampHz} Hz • Rozstaw wysokości ×${p.elevationSpread.toFixed(2)}`;
}

function clearHeadBtnHighlights() {
  document.querySelectorAll("[data-cal-dir]").forEach((b) => {
    b.classList.remove("hit-ok", "hit-miss");
  });
}

function playCurrentCalRound() {
  if (!state.headCal.active || !state.headCal.current) return;
  const target = state.headCal.current;
  // Always play through headphone 3D HRTF engine for ear calibration
  const prevMode = state.outputMode;
  state.outputMode = "headphones";
  playSpeakerPing(target);
  state.outputMode = prevMode;
  els.headCalStatus.textContent =
    `Runda ${state.headCal.index + 1}/${state.headCal.queue.length}: Posłuchaj i kliknij na głowie, skąd słyszysz dźwięk!`;
}

function startHeadCalibration() {
  ensureAudioContext();
  const dirs = ["FL", "FR", "SL", "SR", "TopL", "TopR"];
  // Fisher-Yates shuffle
  for (let i = dirs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [dirs[i], dirs[j]] = [dirs[j], dirs[i]];
  }
  state.headCal = { active: true, queue: dirs, current: dirs[0], index: 0, hits: 0 };
  els.replayHeadCalBtn.disabled = false;
  clearHeadBtnHighlights();
  playCurrentCalRound();
}

function handleHeadDirGuess(guess) {
  if (!state.headCal.active || !state.headCal.current) {
    // Outside calibration, clicking a direction simply previews that speaker!
    playSpeakerPing(guess);
    return;
  }

  const target = state.headCal.current;
  const p = state.earProfile;
  clearHeadBtnHighlights();

  const guessBtn = document.querySelector(`[data-cal-dir="${guess}"]`);
  const targetBtn = document.querySelector(`[data-cal-dir="${target}"]`);

  let note = "";
  if (guess === target) {
    state.headCal.hits++;
    if (guessBtn) guessBtn.classList.add("hit-ok");
    note = `✅ Trafiony! (${DIR_LABELS[target]})`;
  } else {
    if (guessBtn) guessBtn.classList.add("hit-miss");
    if (targetBtn) targetBtn.classList.add("hit-ok");

    const targetIsTop = target.startsWith("Top");
    const guessIsTop = guess.startsWith("Top");
    const targetIsRear = target.startsWith("S");
    const guessIsFront = guess.startsWith("F");
    const targetIsFront = target.startsWith("F");
    const guessIsRear = guess.startsWith("S");

    if (targetIsTop && !guessIsTop) {
      // Overhead felt too low -> boost Blauert overhead band, shift frequency up, widen elevation!
      p.topGainDb = Math.min(10.0, p.topGainDb + 1.5);
      p.topFreqHz = Math.min(10800, p.topFreqHz + 450);
      p.elevationSpread = Math.min(1.5, p.elevationSpread + 0.14);
      note = `🔧 Było ${DIR_LABELS[target]}, usłyszałeś ${DIR_LABELS[guess]} — wzmacniam pasmo GÓRY i podnoszę kąt nad głową!`;
    } else if (!targetIsTop && guessIsTop) {
      // Ground felt too high -> deepen horizon pinna notch & push ground lower!
      p.horizonNotchDb = Math.max(-7.0, p.horizonNotchDb - 1.4);
      p.horizonNotchHz = Math.max(6000, p.horizonNotchHz - 350);
      p.elevationSpread = Math.min(1.5, p.elevationSpread + 0.12);
      note = `🔧 Było ${DIR_LABELS[target]}, usłyszałeś ${DIR_LABELS[guess]} — obniżam warstwę dolną, żeby nie brzmiała „u góry”!`;
    } else if ((targetIsRear && guessIsFront) || (targetIsFront && guessIsRear)) {
      // Front-back confusion -> strengthen rear pinna high-frequency shadow!
      p.rearDampHz = Math.max(3200, p.rearDampHz - 750);
      note = `🔧 Pomylony Przód/Tył (było ${DIR_LABELS[target]}) — wzmacniam efekt cienia małżowiny dla tyłu!`;
    } else {
      note = `ℹ️ Było ${DIR_LABELS[target]}, kliknąłeś ${DIR_LABELS[guess]}.`;
    }
    applyEarProfileToAudio();
  }

  state.headCal.index++;
  if (state.headCal.index >= state.headCal.queue.length) {
    state.headCal.active = false;
    state.headCal.current = null;
    els.replayHeadCalBtn.disabled = true;
    els.headCalStatus.textContent =
      `${note} — Koniec kalibracji! Wynik: ${state.headCal.hits}/${state.headCal.queue.length}. ` +
      `Profil uszu zapisany — możesz powtórzyć test, żeby sprawdzić poprawę!`;
  } else {
    state.headCal.current = state.headCal.queue[state.headCal.index];
    els.headCalStatus.textContent = `${note} Następny dźwięk za chwilę...`;
    setTimeout(() => {
      clearHeadBtnHighlights();
      playCurrentCalRound();
    }, 1100);
  }
}

els.toggleHeadCalBtn.addEventListener("click", () => {
  const open = els.headCalBox.style.display === "none";
  els.headCalBox.style.display = open ? "block" : "none";
  els.toggleHeadCalBtn.classList.toggle("active", open);
});

els.startHeadCalBtn.addEventListener("click", startHeadCalibration);
els.replayHeadCalBtn.addEventListener("click", playCurrentCalRound);
els.resetEarProfileBtn.addEventListener("click", () => {
  state.earProfile = { ...DEFAULT_EAR_PROFILE };
  applyEarProfileToAudio();
  els.headCalStatus.textContent = "↺ Przywrócono domyślny profil uszu.";
});

document.querySelectorAll("[data-cal-dir]").forEach((btn) => {
  btn.addEventListener("click", () => handleHeadDirGuess(btn.dataset.calDir));
});

function computeXtcGeometry() {
  const D = state.deskXtc.distCm / 100.0;      // distance from head to speaker line (m)
  const halfS = (state.deskXtc.spanCm / 100.0) / 2.0; // half distance between speakers (m)
  const earR = 0.0875; // average half-head ear radius (~8.75 cm)
  const dNear = Math.hypot(D, Math.max(0.01, halfS - earR));
  const dFar = Math.hypot(D, halfS + earR);
  const dtSec = Math.max(0.00005, (dFar - dNear) / 343.0);
  const angleDeg = Math.round((2 * Math.atan2(halfS, D) * 180) / Math.PI);
  return { dtSec, angleDeg };
}

function updateDeskXtc() {
  const { dtSec, angleDeg } = computeXtcGeometry();
  if (els.xtcDistVal) els.xtcDistVal.textContent = `${state.deskXtc.distCm} cm`;
  if (els.xtcSpanVal) els.xtcSpanVal.textContent = `${state.deskXtc.spanCm} cm`;
  if (els.xtcStrengthVal) els.xtcStrengthVal.textContent = `${Math.round(state.deskXtc.strength * 100)}%`;
  if (els.xtcMathBadge) {
    els.xtcMathBadge.textContent = `Δt: ${(dtSec * 1000).toFixed(2)} ms • Kąt: ${angleDeg}°`;
  }

  if (!state.xtcNodes || !state.audioCtx) return;
  const now = state.audioCtx.currentTime;
  const g = state.deskXtcEnabled ? state.deskXtc.strength : 0.0;
  const { tap1R2L, tap1L2R, tap2L2L, tap2R2R } = state.xtcNodes;

  tap1R2L.d.delayTime.setTargetAtTime(dtSec, now, 0.02);
  tap1L2R.d.delayTime.setTargetAtTime(dtSec, now, 0.02);
  tap2L2L.d.delayTime.setTargetAtTime(dtSec * 2, now, 0.02);
  tap2R2R.d.delayTime.setTargetAtTime(dtSec * 2, now, 0.02);

  tap1R2L.g.gain.setTargetAtTime(-g, now, 0.02);
  tap1L2R.g.gain.setTargetAtTime(-g, now, 0.02);
  tap2L2L.g.gain.setTargetAtTime(g * g, now, 0.02);
  tap2R2R.g.gain.setTargetAtTime(g * g, now, 0.02);
}

els.deskXtcBtn.addEventListener("click", () => {
  state.deskXtcEnabled = !state.deskXtcEnabled;
  els.deskXtcBtn.textContent = state.deskXtcEnabled
    ? "🖥️ Głośniki biurkowe 3D (XTC): WŁ"
    : "🖥️ Głośniki biurkowe 3D (XTC): WYŁ";
  els.deskXtcBtn.classList.toggle("active", state.deskXtcEnabled);
  els.deskXtcPanel.style.display = state.deskXtcEnabled ? "block" : "none";
  updateDeskXtc();
});

[els.xtcDist, els.xtcSpan, els.xtcStrength].forEach((s) => {
  s.addEventListener("input", () => {
    state.deskXtc.distCm = parseInt(els.xtcDist.value, 10);
    state.deskXtc.spanCm = parseInt(els.xtcSpan.value, 10);
    state.deskXtc.strength = parseInt(els.xtcStrength.value, 10) / 100.0;
    updateDeskXtc();
  });
});

// Expose live 8-channel 5.1.2 RMS telemetry & mix-group controls for 3D Mixer Atmos Renderer
const _telemetryBuf = new Float32Array(128);
const _spkVectors = {
  FL:   { x: -0.78, y: 0.38, z: -0.80 },
  C:    { x:  0.00, y: 0.38, z: -0.88 },
  FR:   { x:  0.78, y: 0.38, z: -0.80 },
  SL:   { x: -0.82, y: 0.38, z:  0.80 },
  SR:   { x:  0.82, y: 0.38, z:  0.80 },
  TopL: { x: -0.58, y: 0.94, z: -0.05 },
  TopR: { x:  0.58, y: 0.94, z: -0.05 },
};

window.getLoadedMyAtmosFilename = function () {
  return state.loadedFilename || null;
};

window.getAtmosLiveTelemetry = function () {
  const levels = { FL: 0, FR: 0, C: 0, LFE: 0, SL: 0, SR: 0, TopL: 0, TopR: 0 };
  const currentTitle = (state.loadedManifest && state.loadedManifest.title) || state.loadedFilename || "";
  const isLoaded = Boolean(state.loadedManifest);
  const isActive = Boolean(state.isPlaying);
  if (!state.audioCtx || !state.analysers) {
    return { active: isActive, loaded: isLoaded, title: currentTitle, levels, centroid: { x: 0, y: 0.38, z: -0.3, energy: 0 } };
  }
  for (const ch of Object.keys(levels)) {
    const an = state.analysers[ch];
    if (!an) continue;
    an.getFloatTimeDomainData(_telemetryBuf);
    let sum = 0;
    for (let i = 0; i < _telemetryBuf.length; i++) sum += _telemetryBuf[i] * _telemetryBuf[i];
    const rms = Math.sqrt(sum / _telemetryBuf.length);
    // Perceptual compression so subtle surround/height cues are clearly visible
    levels[ch] = Math.min(1.0, Math.pow(rms * 3.4, 0.65));
  }
  let wx = 0, wy = 0, wz = 0, wSum = 0;
  for (const [ch, v] of Object.entries(_spkVectors)) {
    const e = levels[ch];
    if (e > 0.02) {
      const w = e * e;
      wx += v.x * w;
      wy += v.y * w;
      wz += v.z * w;
      wSum += w;
    }
  }
  const centroid = wSum > 0.001
    ? { x: wx / wSum, y: wy / wSum, z: wz / wSum, energy: Math.min(1.0, Math.sqrt(wSum)) }
    : { x: 0, y: 0.38, z: -0.25, energy: 0 };
  return {
    active: isActive,
    loaded: isLoaded,
    title: currentTitle,
    levels,
    centroid,
  };
};

window.setAtmosMixGroup = function (group, val) {
  if (!state.mixGroups || !(group in state.mixGroups)) return;
  state.mixGroups[group] = Math.max(0, Math.min(2.0, Number(val)));
  updateSpatialPositions();
};

window.setAtmosChannelGain = function (ch, val) {
  if (!state.mixChannels || !(ch in state.mixChannels)) return;
  state.mixChannels[ch] = Math.max(0, Math.min(2.0, Number(val)));
  updateSpatialPositions();
};

window.getAtmosChannelGains = function () {
  return Object.assign({}, state.mixChannels);
};

window.applyScannedEarProfile = function (scanned) {
  if (!scanned || typeof scanned !== "object") return;
  state.earProfile = { ...state.earProfile, ...scanned };
  applyEarProfileToAudio();
  updateSpatialPositions();
};

window.getAtmosMixGroups = function () {
  return Object.assign({}, state.mixGroups);
};

drawRoom();
updateDeskXtc();
applyEarProfileToAudio();
refreshLibrary();
fetchServerInfo();


// Hook for Interactive Virtual Room (virtual_room.js) to update real-time 3D HRTF panner coordinates
window.applyVirtualRoomPositions = function (speakers, listener) {
  if (!speakers || !listener || !state || !state.panners) return;
  const ctx = state.ctx;
  const now = ctx ? ctx.currentTime : 0;
  Object.entries(speakers).forEach(([ch, pos]) => {
    const panner = state.panners[ch];
    if (!panner) return;
    const rx = Number(pos.x || 0) - Number(listener.x || 0);
    const ry = Number(pos.y || 1) - Number(listener.y || 1);
    const rz = Number(pos.z || 0) - Number(listener.z || 0);
    if (ctx && panner.positionX && panner.positionX.setTargetAtTime) {
      panner.positionX.setTargetAtTime(rx, now, 0.03);
      panner.positionY.setTargetAtTime(ry, now, 0.03);
      panner.positionZ.setTargetAtTime(rz, now, 0.03);
    } else if (typeof panner.setPosition === "function") {
      panner.setPosition(rx, ry, rz);
    }
  });
};


// ---- AntSonic v3 Global Hooks: Movie AutoEQ + Live 3D Head Tracking ----
const _MOVIE_AUTOEQ = {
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

window.applyMovieAutoEq = function applyMovieAutoEq(profileKey) {
  const gains = _MOVIE_AUTOEQ[profileKey] || _MOVIE_AUTOEQ.flat;
  if (!state.audioCtx || !state.autoEqNodes || !state.autoEqNodes.length) return;
  gains.forEach((db, idx) => {
    if (state.autoEqNodes[idx]) {
      state.autoEqNodes[idx].gain.setTargetAtTime(db, state.audioCtx.currentTime, 0.04);
    }
  });
};

window.setAntSonicHeadOrientation = function setAntSonicHeadOrientation(yawDeg, pitchDeg) {
  if (!state.audioCtx || !state.audioCtx.listener) return;
  const yaw = (Number(yawDeg || 0) * Math.PI) / 180;
  const pitch = (Number(pitchDeg || 0) * Math.PI) / 180;
  const fx = Math.sin(yaw) * Math.cos(pitch);
  const fy = Math.sin(pitch);
  const fz = -Math.cos(yaw) * Math.cos(pitch);
  const ux = -Math.sin(yaw) * Math.sin(pitch);
  const uy = Math.cos(pitch);
  const uz = Math.cos(yaw) * Math.sin(pitch);

  const l = state.audioCtx.listener;
  const t = state.audioCtx.currentTime;
  if (l.forwardX) {
    l.forwardX.setTargetAtTime(fx, t, 0.02);
    l.forwardY.setTargetAtTime(fy, t, 0.02);
    l.forwardZ.setTargetAtTime(fz, t, 0.02);
    l.upX.setTargetAtTime(ux, t, 0.02);
    l.upY.setTargetAtTime(uy, t, 0.02);
    l.upZ.setTargetAtTime(uz, t, 0.02);
  } else if (typeof l.setOrientation === "function") {
    l.setOrientation(fx, fy, fz, ux, uy, uz);
  }
};
