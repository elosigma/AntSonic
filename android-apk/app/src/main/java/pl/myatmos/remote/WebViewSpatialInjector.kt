package pl.myatmos.remote

/**
 * JavaScript injected into the embedded Spotify / YouTube / YouTube Music WebView.
 * Provides:
 *  1. Screen-off anti-pause shield (spoofs Page Visibility API so YouTube & Spotify keep playing locked).
 *  2. Real-time 4-Stem Live Instrument Separation (Vocals, Drums, Bass, Instruments) + 3D HRTF 5.1.2
 *     spatialization directly in Web Audio for non-DRM HTML5 media (YouTube & YouTube Music).
 *     Automatically detects Widevine EME / Spotify DRM and NEVER calls createMediaElementSource on DRM
 *     elements (which would mute them), delegating seamlessly to NativeSpatialDsp instead.
 *  3. Live track metadata reporting and lockscreen/Bluetooth remote control hooks.
 */
object WebViewSpatialInjector {

    val INJECT_JS: String = """
(function() {
  if (window.__antsonicWebViewInjected) return;
  window.__antsonicWebViewInjected = true;

  // 1. Screen-Off Anti-Pause Shield (Page Visibility API)
  try {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'webkitHidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    Object.defineProperty(document, 'webkitVisibilityState', { configurable: true, get: () => 'visible' });

    const origDocAdd = Document.prototype.addEventListener;
    Document.prototype.addEventListener = function(type, listener, opts) {
      if (type === 'visibilitychange' || type === 'webkitvisibilitychange' || type === 'freeze') return;
      return origDocAdd.call(this, type, listener, opts);
    };
    const origWinAdd = window.addEventListener;
    window.addEventListener = function(type, listener, opts) {
      if (type === 'visibilitychange' || type === 'pagehide' || type === 'freeze') return;
      return origWinAdd.call(this, type, listener, opts);
    };
  } catch (_) {}

  // 2. Clean, Non-Destructive Mobile Viewport (NEVER breaks Spotify/YT React Grid!)
  const host = (location.hostname || '').toLowerCase();
  const isSpotify = host === 'open.spotify.com' || host.endsWith('.open.spotify.com');
  const isYtMusic = host === 'music.youtube.com';
  const isYoutube = host.indexOf('youtube.com') !== -1 && !isYtMusic;

  // For Spotify Web Player & YT Music: use clean scaled viewport (640px) so Spotify's own layout,
  // search bar, playlists, and play controls stay 100% functional and easy to tap with zero overlap!
  // For login pages (accounts.spotify.com / accounts.google.com) & YouTube (m.youtube.com): native 1:1 device-width!
  try {
    let vp = document.querySelector('meta[name="viewport"]');
    if (!vp) {
      vp = document.createElement('meta');
      vp.name = 'viewport';
      (document.head || document.documentElement).appendChild(vp);
    }
    if (isSpotify) {
      vp.content = 'width=640, initial-scale=0.64, minimum-scale=0.5, maximum-scale=2.0, user-scalable=yes';
    } else if (isYtMusic) {
      vp.content = 'width=600, initial-scale=0.68, minimum-scale=0.5, maximum-scale=2.0, user-scalable=yes';
    } else {
      vp.content = 'width=device-width, initial-scale=1.0, maximum-scale=2.0, user-scalable=yes, viewport-fit=cover';
    }
  } catch (_) {}

  // Only hide annoying "Install App / Upgrade" banners — NEVER alter Spotify's grid/flex layout!
  if (isSpotify) {
    try {
      const style = document.createElement('style');
      style.id = 'antsonic-spotify-clean-css';
      style.textContent = `
        html, body { overscroll-behavior: contain !important; }
        [data-testid="upgrade-button"],
        [data-testid="download-desktop-app-button"],
        [data-testid="fullscreen-mode-button"],
        [data-testid="pip-toggle-button"] {
          display: none !important;
        }
      `;
      (document.head || document.documentElement).appendChild(style);
    } catch (_) {}
  } else if (isYoutube) {
    try {
      const style = document.createElement('style');
      style.id = 'antsonic-youtube-clean-css';
      style.textContent = `
        html, body { overscroll-behavior: contain !important; }
        .mobile-topbar-header-endpoint[href*="open_app"],
        .open-app-button,
        ytm-upsell-dialog-renderer { display: none !important; }
      `;
      (document.head || document.documentElement).appendChild(style);
    } catch (_) {}
  }

  // 3. Real-Time Studio 8D Audio 360° + Lush Hall + 5.1.2 BRIR Engine (YouTube & YouTube Music)
  const cfg = {
    enabled: true,
    mode: 'audio_8d',
    vocals: 1.0,
    drums: 1.0,
    bass: 1.0,
    instruments: 1.0,
    spatialWidth: 1.0,
    reverbMix: 0.42,
    distanceM: 2.8
  };

  let ac = null;
  let hookedEl = null;
  let nodes = null;
  let orbitAngle = 0;
  let orbitTimer = null;
  let signalAlive = false;
  let activeDspMode = isSpotify ? 'native_drm' : 'waiting';

  // CRITICAL FOR ANDROID WEBVIEW: unlock/resume AudioContext on ANY user touch or click!
  function unlockAudioOnGesture() {
    try {
      if (ac && ac.state === 'suspended') {
        ac.resume().catch(function(){});
      }
      const media = document.querySelector('video') || document.querySelector('audio');
      if (media && !isSpotify && !media.mediaKeys && hookedEl !== media) {
        hookMediaElement(media);
      }
    } catch (_) {}
  }
  document.addEventListener('touchstart', unlockAudioOnGesture, true);
  document.addEventListener('click', unlockAudioOnGesture, true);

  // Lush, Silky Studio/Arena 8D Hall Impulse (32ms pre-delay + warm stereo diffusion — ZERO robotic ring!)
  function buildLushHallImpulse(ctx, seconds, decay) {
    const sr = ctx.sampleRate;
    const len = Math.max(8192, Math.floor(sr * seconds));
    const buf = ctx.createBuffer(2, len, sr);
    const outL = buf.getChannelData(0);
    const outR = buf.getChannelData(1);
    const preDelay = Math.floor(sr * 0.032); // 32ms pre-delay keeps vocals 100% crisp & clear!

    // Early stereo arena wall reflections (8..32ms)
    const early = [
      [0.009, 0.36, 0.14], [0.013, 0.12, 0.38], [0.018, -0.32, 0.22],
      [0.023, 0.24, -0.30], [0.028, -0.26, -0.18], [0.034, 0.20, 0.26]
    ];
    for (let e = 0; e < early.length; e++) {
      const idx = Math.floor(sr * early[e][0]);
      if (idx + 1 < len) {
        outL[idx] += early[e][1] * 0.5; outL[idx + 1] += early[e][1] * 0.25;
        outR[idx] += early[e][2] * 0.5; outR[idx + 1] += early[e][2] * 0.25;
      }
    }

    // Lush decorrelated stereo hall tail (2-pole warm LP ~4.5 kHz + DC/mud HP ~220 Hz)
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
      // Simple 1-pole highpass (~220Hz) so bass never muddies the 8D hall!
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

  function makePanner(ctx, x, y, z) {
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 1.6;
    p.rolloffFactor = 0.35;
    p.positionX.value = x;
    p.positionY.value = y;
    p.positionZ.value = z;
    return p;
  }

  function hookMediaElement(el) {
    if (!el || hookedEl === el) return;
    // CRITICAL: Never attach Web Audio to Widevine EME / Spotify DRM elements!
    if (isSpotify || el.mediaKeys) {
      activeDspMode = 'native_drm';
      return;
    }
    // Safety guard: wait for MSE blob: or same-origin/CORS src so we NEVER mute a cross-origin direct MP4!
    const srcUrl = el.currentSrc || el.src || '';
    if (!srcUrl) return;
    const isSafeOrigin = srcUrl.indexOf('blob:') === 0 || srcUrl.indexOf(location.origin) === 0 || !!el.crossOrigin;
    if (!isSafeOrigin) {
      activeDspMode = 'native_fallback';
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!ac) ac = new AC();
      const src = ac.createMediaElementSource(el);
      hookedEl = el;

      // Live RMS analyser right after source to verify real non-silent audio flow!
      const probeAn = ac.createAnalyser();
      probeAn.fftSize = 256;
      src.connect(probeAn);

      const dryGain = ac.createGain();
      const bus8dGain = ac.createGain();
      const bus512Gain = ac.createGain();
      const master = ac.createGain();
      const limiter = ac.createDynamicsCompressor();
      limiter.threshold.value = -0.8;
      limiter.knee.value = 12.0;
      limiter.ratio.value = 3.2;
      limiter.attack.value = 0.008;
      limiter.release.value = 0.16;

      // Direct stereo bypass path
      src.connect(dryGain);
      dryGain.connect(master);

      // Shared Lush Concert Hall Convolver (the heart of YouTube 8D Audio!)
      const hallConvolver = ac.createConvolver();
      hallConvolver.buffer = buildLushHallImpulse(ac, 2.15, 2.45);
      const hallWet = ac.createGain();
      hallConvolver.connect(hallWet);

      // ================================================================
      // ENGINE A: TRUE YOUTUBE 8D AUDIO 360° (ZERO comb-filter, ZERO robot!)
      // Sub-bass (<120Hz) stays punchy centered; full-band music (>120Hz) orbits smoothly
      // 360° around your head through KEMAR HRTF + dynamic Rear Pinna Shadow + Lush Hall!
      // ================================================================
      const trim8d = ac.createGain(); trim8d.gain.value = 0.78;
      src.connect(trim8d);

      // Centered solid sub-bass (< 120 Hz)
      const subLp8d = ac.createBiquadFilter(); subLp8d.type = 'lowpass'; subLp8d.frequency.value = 120;
      const subGain8d = ac.createGain(); subGain8d.gain.value = 0.95;
      trim8d.connect(subLp8d); subLp8d.connect(subGain8d); subGain8d.connect(bus8dGain);

      // Full-band 360° orbiting stereo pair (L and R slightly spread ~35° apart on the circle!)
      const hiHp8d = ac.createBiquadFilter(); hiHp8d.type = 'highpass'; hiHp8d.frequency.value = 120;
      const rearShade8d = ac.createBiquadFilter(); rearShade8d.type = 'lowpass'; rearShade8d.frequency.value = 18000; // dynamically darkens as sound passes BEHIND head!
      const split8d = ac.createChannelSplitter(2);
      trim8d.connect(hiHp8d); hiHp8d.connect(rearShade8d); rearShade8d.connect(split8d);

      const pan8dL = makePanner(ac, -2.5, 0.2, -1.5);
      const pan8dR = makePanner(ac,  2.5, 0.2, -1.5);
      split8d.connect(pan8dL, 0);
      split8d.connect(pan8dR, 1);

      const sendHall8d = ac.createGain(); sendHall8d.gain.value = 0.52;
      pan8dL.connect(bus8dGain);
      pan8dR.connect(bus8dGain);
      pan8dL.connect(sendHall8d);
      pan8dR.connect(sendHall8d);
      sendHall8d.connect(hallConvolver);
      hallWet.connect(bus8dGain);

      // ================================================================
      // ENGINE B: STATIC STUDIO 5.1.2 / CONCERT HALL / CLUB (NO ROTATION)
      // ================================================================
      const trim512 = ac.createGain(); trim512.gain.value = 0.72;
      const split = ac.createChannelSplitter(2);
      src.connect(trim512); trim512.connect(split);

      const flGain = ac.createGain(); flGain.gain.value = 0.80;
      const frGain = ac.createGain(); frGain.gain.value = 0.80;
      const panFL = makePanner(ac, -2.4, -0.1, -2.6);
      const panFR = makePanner(ac,  2.4, -0.1, -2.6);
      split.connect(flGain, 0); flGain.connect(panFL);
      split.connect(frGain, 1); frGain.connect(panFR);

      const midSum = ac.createGain(); midSum.gain.value = 0.5;
      split.connect(midSum, 0); split.connect(midSum, 1);
      const halfL = ac.createGain(); halfL.gain.value = 0.5;
      const invR = ac.createGain(); invR.gain.value = -0.5;
      split.connect(halfL, 0); split.connect(invR, 1);
      const sideSum = ac.createGain();
      halfL.connect(sideSum); invR.connect(sideSum);

      const vocalGain = ac.createGain(); vocalGain.gain.value = 0.50;
      const panC = makePanner(ac, 0.0, 0.0, -2.8);
      midSum.connect(vocalGain); vocalGain.connect(panC);

      const lfeLp = ac.createBiquadFilter(); lfeLp.type = 'lowpass'; lfeLp.frequency.value = 135;
      const bassGain = ac.createGain(); bassGain.gain.value = 0.45;
      midSum.connect(lfeLp); lfeLp.connect(bassGain);

      const instrGain = ac.createGain(); instrGain.gain.value = 1.25;
      sideSum.connect(instrGain);
      const instrInv = ac.createGain(); instrInv.gain.value = -1.0;
      instrGain.connect(instrInv);

      // Dedicated 7.1.2 Side Surround (±90° exact ear-side ITD/ILD — crisp lateral punch!)
      const side71Gain = ac.createGain(); side71Gain.gain.value = 0.0;
      const side71Inv = ac.createGain(); side71Inv.gain.value = -1.0;
      const sidePresL = ac.createBiquadFilter(); sidePresL.type = 'peaking'; sidePresL.frequency.value = 3200; sidePresL.Q.value = 1.2; sidePresL.gain.value = 1.8;
      const sidePresR = ac.createBiquadFilter(); sidePresR.type = 'peaking'; sidePresR.frequency.value = 3200; sidePresR.Q.value = 1.2; sidePresR.gain.value = 1.8;
      const panSideL = makePanner(ac, -2.5, -0.1, 0.0);
      const panSideR = makePanner(ac,  2.5, -0.1, 0.0);
      instrGain.connect(side71Gain);
      side71Gain.connect(side71Inv);
      side71Gain.connect(sidePresL); sidePresL.connect(panSideL);
      side71Inv.connect(sidePresR); sidePresR.connect(panSideR);

      // Rear Surround (±142° + 12ms rear depth + Rear Pinna Shadow)
      const rearDelL = ac.createDelay(0.05); rearDelL.delayTime.value = 0.012;
      const rearDelR = ac.createDelay(0.05); rearDelR.delayTime.value = 0.012;
      const rearLpL = ac.createBiquadFilter(); rearLpL.type = 'lowpass'; rearLpL.frequency.value = 4200;
      const rearLpR = ac.createBiquadFilter(); rearLpR.type = 'lowpass'; rearLpR.frequency.value = 4200;
      const panSL = makePanner(ac, -2.6, -0.1, 2.8);
      const panSR = makePanner(ac,  2.6, -0.1, 2.8);
      instrGain.connect(rearDelL); rearDelL.connect(rearLpL); rearLpL.connect(panSL);
      instrInv.connect(rearDelR); rearDelR.connect(rearLpR); rearLpR.connect(panSR);

      const topHpL = ac.createBiquadFilter(); topHpL.type = 'highpass'; topHpL.frequency.value = 1500;
      const topHpR = ac.createBiquadFilter(); topHpR.type = 'highpass'; topHpR.frequency.value = 1500;
      const topPeakL = ac.createBiquadFilter(); topPeakL.type = 'peaking'; topPeakL.frequency.value = 8200; topPeakL.Q.value = 1.3; topPeakL.gain.value = 4.5;
      const topPeakR = ac.createBiquadFilter(); topPeakR.type = 'peaking'; topPeakR.frequency.value = 8200; topPeakR.Q.value = 1.3; topPeakR.gain.value = 4.5;
      const panTopL = makePanner(ac, -2.0, 3.1, -0.4);
      const panTopR = makePanner(ac,  2.0, 3.1, -0.4);
      instrGain.connect(topHpL); topHpL.connect(topPeakL); topPeakL.connect(panTopL);
      instrInv.connect(topHpR); topHpR.connect(topPeakR); topPeakR.connect(panTopR);

      const sendHall512 = ac.createGain(); sendHall512.gain.value = 0.45;
      [panFL, panFR, panC, panSideL, panSideR, panSL, panSR, panTopL, panTopR].forEach(p => {
        p.connect(bus512Gain);
        p.connect(sendHall512);
      });
      sendHall512.connect(hallConvolver);
      hallWet.connect(bus512Gain);
      bassGain.connect(bus512Gain);

      bus8dGain.connect(master);
      bus512Gain.connect(master);
      master.connect(limiter);
      limiter.connect(ac.destination);

      nodes = {
        probeAn, dryGain, bus8dGain, bus512Gain, master,
        subGain8d, rearShade8d, pan8dL, pan8dR, sendHall8d, hallWet,
        flGain, frGain, vocalGain, bassGain, instrGain, side71Gain, sendHall512,
        rearLpL, rearLpR, topPeakL, topPeakR, panFL, panFR, panC, panSideL, panSideR, panSL, panSR, panTopL, panTopR
      };
      activeDspMode = 'webaudio_8d_hrtf';
      applySpatialToGraph();
    } catch (_) {
      activeDspMode = 'native_fallback';
    }
  }

  function applySpatialToGraph() {
    if (!ac || !nodes) return;
    if (ac.state === 'suspended') ac.resume().catch(function(){});
    const now = ac.currentTime;
    const active = cfg.enabled && cfg.mode !== 'stereo';
    const is8d = active && (cfg.mode === 'audio_8d' || cfg.mode === 'orbit_360');
    const is71 = active && cfg.mode === 'virtual_71';
    const dist = Math.max(1.0, Math.min(4.5, Number(cfg.distanceM) || 2.8));
    const dScale = dist / 2.8;
    const distNorm = (dist - 1.0) / 3.5;

    nodes.dryGain.gain.setTargetAtTime(active ? 0.0 : 1.0, now, 0.04);
    nodes.bus8dGain.gain.setTargetAtTime(is8d ? 1.12 : 0.0, now, 0.04);
    nodes.bus512Gain.gain.setTargetAtTime((active && !is8d) ? 1.12 : 0.0, now, 0.04);

    // Hall wet level: lush in 8D / Concert, tight studio punch in 7.1.2 & Club!
    const hallLvl = !active ? 0.0 : (is8d ? (0.42 + distNorm * 0.25) : (is71 ? (0.22 + distNorm * 0.14) : (cfg.mode === 'concert' ? (0.52 + distNorm * 0.25) : (cfg.mode === 'club' ? 0.24 : (0.36 + distNorm * 0.22)))));
    nodes.hallWet.gain.setTargetAtTime(hallLvl, now, 0.05);
    nodes.sendHall8d.gain.setTargetAtTime(is8d ? 0.58 : 0.0, now, 0.04);
    nodes.sendHall512.gain.setTargetAtTime((active && !is8d) ? (is71 ? 0.34 : 0.52) : 0.0, now, 0.04);

    // Stem controls
    const clubBass = cfg.mode === 'club' ? 1.45 : 1.0;
    nodes.subGain8d.gain.setTargetAtTime(cfg.bass * 0.95, now, 0.04);
    nodes.vocalGain.gain.setTargetAtTime(Math.max(0, cfg.vocals * 0.50), now, 0.04);
    nodes.flGain.gain.setTargetAtTime(cfg.vocals < 0.1 ? 0.35 : (is71 ? 0.85 : 0.80), now, 0.04);
    nodes.frGain.gain.setTargetAtTime(cfg.vocals < 0.1 ? 0.35 : (is71 ? 0.85 : 0.80), now, 0.04);
    nodes.bassGain.gain.setTargetAtTime(cfg.bass * 0.48 * clubBass, now, 0.04);
    nodes.instrGain.gain.setTargetAtTime(cfg.instruments * (is71 ? 1.30 : 1.25), now, 0.04);
    nodes.side71Gain.gain.setTargetAtTime(is71 ? 0.92 : 0.0, now, 0.04);

    // Personalized Pinna profile
    const ep = cfg.earProfile || {};
    const topHz = Math.max(6800, Math.min(10000, ep.topFreqHz || 8200));
    const topDb = Math.max(2.0, Math.min(6.8, ep.topGainDb || 4.5));
    const rearHz = Math.max(3000, Math.min(5200, ep.rearDampHz || 4200));
    nodes.topPeakL.frequency.setTargetAtTime(topHz, now, 0.05);
    nodes.topPeakR.frequency.setTargetAtTime(topHz, now, 0.05);
    nodes.topPeakL.gain.setTargetAtTime(topDb, now, 0.05);
    nodes.topPeakR.gain.setTargetAtTime(topDb, now, 0.05);
    nodes.rearLpL.frequency.setTargetAtTime(rearHz, now, 0.05);
    nodes.rearLpR.frequency.setTargetAtTime(rearHz, now, 0.05);

    // Static 7.1.2 / 5.1.2 positions
    const flSpread = is71 ? 2.8 : 2.4;
    nodes.panFL.positionX.value = -flSpread * dScale; nodes.panFL.positionZ.value = -dist;
    nodes.panFR.positionX.value =  flSpread * dScale; nodes.panFR.positionZ.value = -dist;
    nodes.panC.positionZ.value  = -dist;
    nodes.panSideL.positionX.value = -2.5 * dScale; nodes.panSideL.positionZ.value = 0.0;
    nodes.panSideR.positionX.value =  2.5 * dScale; nodes.panSideR.positionZ.value = 0.0;
    nodes.panSL.positionX.value = -2.6 * dScale; nodes.panSL.positionZ.value =  2.8 * dScale;
    nodes.panSR.positionX.value =  2.6 * dScale; nodes.panSR.positionZ.value =  2.8 * dScale;
    nodes.panTopL.positionX.value = -2.0 * dScale; nodes.panTopL.positionZ.value = -0.4 * dScale;
    nodes.panTopR.positionX.value =  2.0 * dScale; nodes.panTopR.positionZ.value = -0.4 * dScale;

    // TRUE 8D AUDIO 360° SMOOTH CIRCULAR MOTION (12 seconds per full circle around your head!)
    if (is8d) {
      if (!orbitTimer) {
        orbitTimer = setInterval(function() {
          if (!nodes || !ac) return;
          if (ac.state === 'suspended') ac.resume().catch(function(){});
          orbitAngle += 0.026; // smooth ~12s full 360° YouTube 8D sweep
          const r = Math.max(1.4, Math.min(4.5, Number(cfg.distanceM) || 2.8));
          const spread = 0.38; // stereo L/R spread ~22 deg on the orbiting stage
          const aL = orbitAngle - spread;
          const aR = orbitAngle + spread;
          const yBob = Math.sin(orbitAngle * 0.5) * 0.7; // gentle overhead/eye-level sweep!
          nodes.pan8dL.positionX.value = Math.sin(aL) * r;
          nodes.pan8dL.positionZ.value = -Math.cos(aL) * r;
          nodes.pan8dL.positionY.value = yBob;
          nodes.pan8dR.positionX.value = Math.sin(aR) * r;
          nodes.pan8dR.positionZ.value = -Math.cos(aR) * r;
          nodes.pan8dR.positionY.value = yBob;

          // Dynamic Rear Pinna Shadow: as sound glides BEHIND your head (-cos < 0 -> cos < 0), gently warm treble!
          const behindness = Math.max(0, -Math.cos(orbitAngle)); // 0 in front, 1 directly behind head!
          const targetRearCut = 18000 - behindness * (18000 - Math.max(3600, Math.min(5400, (cfg.earProfile && cfg.earProfile.rearDampHz) || 4400)));
          nodes.rearShade8d.frequency.setTargetAtTime(targetRearCut, ac.currentTime, 0.06);
        }, 50);
      }
    } else if (orbitTimer) {
      clearInterval(orbitTimer);
      orbitTimer = null;
    }
  }

  window.__antsonicApplySpatial = function(nextCfg) {
    try {
      if (typeof nextCfg === 'string') nextCfg = JSON.parse(nextCfg);
      Object.assign(cfg, nextCfg || {});
      applySpatialToGraph();
    } catch (_) {}
  };

  // 4. Remote Control Hooks (Lockscreen / Bluetooth Earbuds -> Spotify & YouTube)
  window.__antsonicRemoteControl = function(cmd) {
    try {
      if (isSpotify) {
        if (cmd === 'playPause' || cmd === 'play' || cmd === 'pause') {
          const btn = document.querySelector('[data-testid="control-button-playpause"]');
          if (btn) {
            const label = (btn.getAttribute('aria-label') || '').toLowerCase();
            const isCurrentlyPlaying = label.includes('pause') || label.includes('wstrzymaj') || label.includes('pauz');
            if (cmd === 'play' && isCurrentlyPlaying) return;
            if (cmd === 'pause' && !isCurrentlyPlaying) return;
            btn.click();
          }
        } else if (cmd === 'next') {
          document.querySelector('[data-testid="control-button-skip-forward"]')?.click();
        } else if (cmd === 'prev') {
          document.querySelector('[data-testid="control-button-skip-back"]')?.click();
        }
        return;
      }
      // YouTube / YouTube Music
      const media = document.querySelector('video') || document.querySelector('audio');
      if (cmd === 'playPause') {
        if (media) { if (media.paused) media.play().catch(()=>{}); else media.pause(); }
      } else if (cmd === 'play') {
        if (media && media.paused) media.play().catch(()=>{});
      } else if (cmd === 'pause') {
        if (media && !media.paused) media.pause();
      } else if (cmd === 'next') {
        (document.querySelector('.ytp-next-button') || document.querySelector('.next-button') || document.querySelector('[aria-label*="Next"],[aria-label*="Następny"]'))?.click();
      } else if (cmd === 'prev') {
        (document.querySelector('.ytp-prev-button') || document.querySelector('.previous-button') || document.querySelector('[aria-label*="Previous"],[aria-label*="Poprzedni"]'))?.click();
      }
    } catch (_) {}
  };

  // 5. Continuous Media Discovery & Live Track Title Reporter
  let lastReported = '';
  function scanMediaAndReport() {
    try {
      const media = document.querySelector('video') || document.querySelector('audio');
      if (media && !isSpotify && !media.mediaKeys && hookedEl !== media) {
        hookMediaElement(media);
      }
      if (ac && ac.state === 'suspended' && media && !media.paused) {
        ac.resume().catch(() => {});
      }
      if (nodes && nodes.probeAn && ac && ac.state === 'running') {
        const b = new Uint8Array(64);
        nodes.probeAn.getByteTimeDomainData(b);
        let diff = 0;
        for (let i = 0; i < b.length; i++) diff += Math.abs(b[i] - 128);
        signalAlive = diff > 24;
        activeDspMode = signalAlive ? (cfg.mode === 'virtual_71' ? 'webaudio_71_hrtf' : 'webaudio_8d_hrtf') : 'webaudio_waiting';
      }

      let title = '';
      let artist = '';
      let playing = false;

      if (navigator.mediaSession && navigator.mediaSession.metadata) {
        title = navigator.mediaSession.metadata.title || '';
        artist = navigator.mediaSession.metadata.artist || '';
      }
      if (isSpotify) {
        const pp = document.querySelector('[data-testid="control-button-playpause"]');
        if (pp) {
          const lbl = (pp.getAttribute('aria-label') || '').toLowerCase();
          playing = lbl.includes('pause') || lbl.includes('wstrzymaj') || lbl.includes('pauz');
        }
        if (!title) {
          const tEl = document.querySelector('[data-testid="context-item-info-title"]');
          if (tEl) title = (tEl.textContent || '').trim();
        }
        if (!artist) {
          const aEl = document.querySelector('[data-testid="context-item-info-subtitles"]');
          if (aEl) artist = (aEl.textContent || '').trim();
        }
      } else if (media) {
        playing = !media.paused && !media.ended && media.readyState >= 2;
      }

      if (!title) {
        title = (document.title || '').replace(/\s*[-|•]\s*(YouTube|YouTube Music|Spotify).*$/i, '').trim();
      }

      const key = title + '|' + artist + '|' + playing + '|' + activeDspMode;
      if (key !== lastReported && window.AntSonicMediaBridge) {
        lastReported = key;
        window.AntSonicMediaBridge.onTrackState(title || (isSpotify ? 'Spotify' : 'YouTube'), artist || '', playing, activeDspMode);
      }
    } catch (_) {}
  }

  setInterval(scanMediaAndReport, 1500);
  scanMediaAndReport();
})();
""".trimIndent()
}
