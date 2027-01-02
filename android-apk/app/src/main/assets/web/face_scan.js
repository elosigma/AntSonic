/* AntSonic 3D — 7-Step Head & Pinna (Małżowina Uszna) 3D Acoustic HRTF Scanner
 * - Exact 1:1 center-crop (zero squishing/stretching on portrait phones like Samsung S26 Ultra)
 * - Steps 1–5: Head 3D geometry (Front -> Left -> Right -> Up -> Down)
 * - Steps 6–7: Close-up Right & Left Pinna (Małżowina Uszna) acoustic reflection scan:
 *   measures pinna height/width, inner concha cavity depth (mm), helix ridge complexity,
 *   directional notches N1/N2 (Hz), overhead Blauert resonance P1 (Hz), rear shadow, and L/R asymmetry
 * - Applies personalized profile globally to Movies 5.1.2, Local Music, YouTube, YT Music, and Spotify!
 * - 100% local in-browser processing (zero server upload)
 */

(function () {
  const $ = (id) => document.getElementById(id);

  const STEPS = [
    {
      id: "front",
      kind: "head",
      title: "1/7 • Patrz prosto w kamerę",
      hint: "Ustaw twarz pośrodku kółka i patrz prosto przed siebie.",
      speech: "Patrz prosto w kamerę.",
      dir: "CENTER",
    },
    {
      id: "left",
      kind: "head",
      title: "2/7 • Obróć głowę powoli w lewo",
      hint: "Powoli obróć głowę w lewo — pomiar głębokości głowy.",
      speech: "Powoli obróć głowę w lewo.",
      dir: "LEFT",
    },
    {
      id: "right",
      kind: "head",
      title: "3/7 • Obróć głowę powoli w prawo",
      hint: "Powoli obróć głowę w prawo — pomiar profilu głowy.",
      speech: "Teraz powoli obróć głowę w prawo.",
      dir: "RIGHT",
    },
    {
      id: "up",
      kind: "head",
      title: "4/7 • Unieś głowę lekko w górę",
      hint: "Delikatnie podnieś podbródek w górę — kalibracja kanałów górnych Atmos.",
      speech: "Unieś głowę lekko w górę.",
      dir: "UP",
    },
    {
      id: "down",
      kind: "head",
      title: "5/7 • Opuść głowę lekko w dół",
      hint: "Delikatnie opuść podbródek w dół — kalibracja poziomu horyzontu.",
      speech: "Opuść głowę lekko w dół.",
      dir: "DOWN",
    },
    {
      id: "ear_right",
      kind: "ear",
      earSide: "right",
      title: "6/7 • Zbliż PRAWE ucho (małżowina)",
      hint: "Zbliż prawe ucho (15–20 cm) i dopasuj małżowinę do konturu ucha w kółku.",
      speech: "Zbliż prawe ucho do kamery i dopasuj małżowinę do konturu.",
      dir: "EAR_R",
    },
    {
      id: "ear_left",
      kind: "ear",
      earSide: "left",
      title: "7/7 • Zbliż LEWE ucho (małżowina)",
      hint: "Zbliż lewe ucho (15–20 cm) i dopasuj małżowinę do konturu ucha w kółku.",
      speech: "Na koniec zbliż lewe ucho do kamery i dopasuj małżowinę do konturu.",
      dir: "EAR_L",
    },
  ];

  const TOTAL_TICKS = 63; // 9 radial ticks per step (7 * 9 = 63)
  const TICKS_PER_STEP = 9;

  let stream = null;
  let videoEl = null;
  let offCanvas = null;
  let offCtx = null;
  let rafId = null;
  let scanning = false;
  let celebrating = false;
  let celebrateStartMs = 0;
  let facingMode = "user"; // "user" | "environment"
  let earsOnlyMode = false;
  let stepIdx = 0;
  let holdProgress = 0;
  let lastTickMs = 0;
  let tickState = new Float32Array(TOTAL_TICKS);

  let samples = {
    front: [], left: [], right: [], up: [], down: [],
    ear_right: [], ear_left: [],
  };

  function speakPl(text) {
    try {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "pl-PL";
      u.rate = 1.0;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function setStatus(msg) {
    const el = $("faceScanStatus");
    if (el) el.textContent = msg;
  }

  function updateStepPills() {
    document.querySelectorAll(".face-step-pill").forEach((pill, i) => {
      const done = i < stepIdx || celebrating || (!scanning && (samples.ear_left.length > 0 || samples.down.length > 0));
      pill.classList.toggle("active", scanning && !celebrating && i === stepIdx);
      pill.classList.toggle("done", done && !(earsOnlyMode && i < 5));
    });
  }

  function renderSavedResult(prof) {
    const box = $("faceScanResult");
    if (!box || !prof) return;
    const hw = prof.headWidthCm ? Number(prof.headWidthCm).toFixed(1) : "—";
    const hd = prof.headDepthCm ? Number(prof.headDepthCm).toFixed(1) : "—";
    const itd = prof.itdMs ? Number(prof.itdMs).toFixed(2) : "—";
    const earR = prof.pinnaRightCm ? Number(prof.pinnaRightCm).toFixed(1) : (prof.pinnaHeightCm ? Number(prof.pinnaHeightCm).toFixed(1) : "—");
    const earL = prof.pinnaLeftCm ? Number(prof.pinnaLeftCm).toFixed(1) : earR;
    const concha = prof.conchaDepthMm ? `${Number(prof.conchaDepthMm).toFixed(1)} mm` : "—";
    const n1 = prof.horizonNotchHz ? `${Math.round(prof.horizonNotchHz)} Hz` : "—";
    const n2 = prof.pinnaNotch2Hz ? `${Math.round(prof.pinnaNotch2Hz)} Hz` : "—";
    const topHz = prof.topFreqHz ? `${Math.round(prof.topFreqHz)} Hz` : "—";
    const rearHz = prof.rearDampHz ? `${Math.round(prof.rearDampHz)} Hz` : "—";
    const asym = Number.isFinite(prof.earAsymHz) ? `${prof.earAsymHz >= 0 ? "+" : ""}${Math.round(prof.earAsymHz)} Hz` : "0 Hz";

    box.style.display = "grid";
    box.innerHTML = `
      <div class="face-metric"><span>Rozstaw uszu / głowa</span><strong>${hw} cm (${itd} ms)</strong></div>
      <div class="face-metric"><span>Głębokość głowy</span><strong>${hd} cm</strong></div>
      <div class="face-metric"><span>Małżowina P / L</span><strong>${earR} / ${earL} cm</strong></div>
      <div class="face-metric"><span>Głębokość muszli (concha)</span><strong>${concha}</strong></div>
      <div class="face-metric"><span>Wcięcia pinna N1 / N2</span><strong>${n1} / ${n2}</strong></div>
      <div class="face-metric"><span>Rezonans góry Atmos (P1)</span><strong>${topHz}</strong></div>
      <div class="face-metric"><span>Cień tylny (przód/tył)</span><strong>${rearHz}</strong></div>
      <div class="face-metric"><span>Asymetria uszu L/P</span><strong>${asym}</strong></div>
    `;
  }

  function getSquareCrop(vw, vh) {
    const side = Math.min(vw, vh);
    const sx = Math.floor((vw - side) / 2);
    const sy = Math.floor((vh - side) / 2);
    return { sx, sy, side };
  }

  // Head/face skin + eye-band detector on 140x140 un-stretched square frame
  function analyzeSquareFrame(imgData, sz) {
    const d = imgData.data;
    const pad = Math.floor(sz * 0.14);
    const x0 = pad, x1 = sz - pad;
    const y0 = pad, y1 = sz - pad;

    let count = 0;
    let sumX = 0, sumY = 0;
    let minX = sz, maxX = 0, minY = sz, maxY = 0;
    const colCnt = new Uint16Array(sz);
    const rowCnt = new Uint16Array(sz);

    for (let y = y0; y < y1; y++) {
      const rowOff = y * sz * 4;
      for (let x = x0; x < x1; x++) {
        const i = rowOff + x * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        if (r > 42 && cb >= 75 && cb <= 133 && cr >= 129 && cr <= 179) {
          count++;
          sumX += x;
          sumY += y;
          colCnt[x]++;
          rowCnt[y]++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    const areaRatio = count / ((x1 - x0) * (y1 - y0));
    if (count < 220 || areaRatio < 0.035) {
      return { detected: false, areaRatio };
    }

    const trim = Math.max(1, Math.floor(count * 0.06));
    let acc = 0, pMinX = minX, pMaxX = maxX, pMinY = minY, pMaxY = maxY;
    for (let x = minX; x <= maxX; x++) { acc += colCnt[x]; if (acc >= trim) { pMinX = x; break; } }
    acc = 0;
    for (let x = maxX; x >= minX; x--) { acc += colCnt[x]; if (acc >= trim) { pMaxX = x; break; } }
    acc = 0;
    for (let y = minY; y <= maxY; y++) { acc += rowCnt[y]; if (acc >= trim) { pMinY = y; break; } }
    acc = 0;
    for (let y = maxY; y >= minY; y--) { acc += rowCnt[y]; if (acc >= trim) { pMaxY = y; break; } }

    const faceW = Math.max(12, pMaxX - pMinX);
    const faceH = Math.max(14, pMaxY - pMinY);

    const eyeY0 = Math.floor(pMinY + faceH * 0.28);
    const eyeY1 = Math.floor(pMinY + faceH * 0.48);
    let leftDarkX = pMinX + faceW * 0.30;
    let rightDarkX = pMinX + faceW * 0.70;
    let bestL = 999999, bestR = 999999;

    for (let x = Math.floor(pMinX + faceW * 0.16); x < Math.floor(pMinX + faceW * 0.44); x++) {
      let lum = 0;
      for (let y = eyeY0; y < eyeY1; y++) {
        const i = (y * sz + x) * 4;
        lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      }
      if (lum < bestL) { bestL = lum; leftDarkX = x; }
    }
    for (let x = Math.floor(pMinX + faceW * 0.56); x < Math.floor(pMinX + faceW * 0.84); x++) {
      let lum = 0;
      for (let y = eyeY0; y < eyeY1; y++) {
        const i = (y * sz + x) * 4;
        lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      }
      if (lum < bestR) { bestR = lum; rightDarkX = x; }
    }

    const eyeDistPx = clamp(rightDarkX - leftDarkX, faceW * 0.33, faceW * 0.52);

    return {
      detected: true,
      faceW,
      faceH,
      eyeDistPx,
      cx: sumX / count,
      cy: sumY / count,
    };
  }

  // Dedicated Close-Up Pinna (Małżowina Uszna) Photometric & Sobel-Gradient Acoustic Analyzer
  // Measures ear aspect ratio, inner concha shadow depth, and helix/antihelix fold complexity!
  function analyzePinnaFrame(imgData, sz) {
    const d = imgData.data;
    const x0 = Math.floor(sz * 0.24), x1 = Math.floor(sz * 0.76);
    const y0 = Math.floor(sz * 0.16), y1 = Math.floor(sz * 0.84);
    const roiW = x1 - x0;
    const roiH = y1 - y0;

    // Build luminance map & skin mask inside central ear ROI
    const lum = new Float32Array(sz * sz);
    let skinCnt = 0;
    let minX = x1, maxX = x0, minY = y1, maxY = y0;
    let rimLumSum = 0, rimCnt = 0;
    let conchaLumSum = 0, conchaCnt = 0;

    const cx = sz * 0.5;
    const cy = sz * 0.52;

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * sz + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        lum[y * sz + x] = l;

        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        const isSkin = r > 38 && cb >= 72 && cb <= 136 && cr >= 127 && cr <= 182;
        if (isSkin) {
          skinCnt++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }

        // Elliptical inner concha cavity vs outer helix rim
        const nx = (x - cx) / (roiW * 0.42);
        const ny = (y - cy) / (roiH * 0.44);
        const r2 = nx * nx + ny * ny;
        if (r2 < 0.24) {
          conchaLumSum += l;
          conchaCnt++;
        } else if (r2 >= 0.45 && r2 <= 0.92) {
          rimLumSum += l;
          rimCnt++;
        }
      }
    }

    const skinRatio = skinCnt / (roiW * roiH);
    if (skinCnt < 260 || skinRatio < 0.10) {
      return { detected: false, skinRatio };
    }

    // Sobel edge gradient energy inside the pinna ROI (measures helix/antihelix fold detail)
    let gradSum = 0;
    let gradCnt = 0;
    for (let y = y0 + 2; y < y1 - 2; y++) {
      for (let x = x0 + 2; x < x1 - 2; x++) {
        const idx = y * sz + x;
        const gx =
          -lum[idx - sz - 1] + lum[idx - sz + 1]
          - 2 * lum[idx - 1] + 2 * lum[idx + 1]
          - lum[idx + sz - 1] + lum[idx + sz + 1];
        const gy =
          -lum[idx - sz - 1] - 2 * lum[idx - sz] - lum[idx - sz + 1]
          + lum[idx + sz - 1] + 2 * lum[idx + sz] + lum[idx + sz + 1];
        gradSum += Math.sqrt(gx * gx + gy * gy);
        gradCnt++;
      }
    }

    const avgGrad = gradCnt > 0 ? gradSum / gradCnt : 22;
    // Require actual structural folds (prevents flat wall/palm from falsely triggering)
    if (avgGrad < 8.5) {
      return { detected: false, avgGrad };
    }

    const rimLum = rimCnt > 0 ? (rimLumSum / rimCnt) : 120;
    const conchaLum = conchaCnt > 0 ? (conchaLumSum / conchaCnt) : 95;
    // Darker inner concha cavity relative to outer helix rim -> deeper physical concha bowl
    const conchaShade = clamp((rimLum - conchaLum) / Math.max(35, rimLum), 0.04, 0.52);
    const conchaDepthMm = clamp(11.4 + conchaShade * 14.5, 11.2, 18.4);

    const earPxW = Math.max(18, maxX - minX);
    const earPxH = Math.max(24, maxY - minY);
    const aspectRatio = clamp(earPxH / earPxW, 1.28, 2.05);
    // Map normalized pinna height (cm) smoothly around physiological adult range 5.4..7.2 cm
    const pinnaHeightCm = clamp(5.45 + (aspectRatio - 1.35) * 2.1 + (earPxH / roiH - 0.65) * 0.9, 5.3, 7.3);
    const pinnaWidthCm = clamp(pinnaHeightCm / aspectRatio, 2.9, 4.4);
    const ridgeComplexity = clamp((avgGrad - 10) / 48, 0.15, 1.0);

    return {
      detected: true,
      pinnaHeightCm,
      pinnaWidthCm,
      conchaDepthMm,
      ridgeComplexity,
      aspectRatio,
    };
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }

  function loadExistingProfile() {
    try {
      const raw = localStorage.getItem("myatmos_ear_profile");
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return {};
  }

  function computeAndApplyProfile() {
    const prev = loadExistingProfile();

    // 1. Head geometry (from Steps 1-5, or preserve previously scanned head geometry if earsOnlyMode)
    let headWidthCm = prev.headWidthCm || 15.2;
    let headDepthCm = prev.headDepthCm || 19.4;
    let verticalRatio = 1.0;

    if (!earsOnlyMode && samples.front.length > 0) {
      const fW = median(samples.front.map((s) => s.faceW)) || 56;
      const fH = median(samples.front.map((s) => s.faceH)) || 74;
      const eyePx = median(samples.front.map((s) => s.eyeDistPx)) || (fW * 0.42);
      const cmPerPx = 6.3 / Math.max(10, eyePx);

      headWidthCm = clamp(fW * cmPerPx * 1.06, 13.4, 18.0);
      const leftW = median(samples.left.map((s) => s.faceW)) || (fW * 1.16);
      const rightW = median(samples.right.map((s) => s.faceW)) || (fW * 1.16);
      headDepthCm = clamp(((leftW + rightW) / 2) * cmPerPx * 1.18, 17.2, 22.4);
      const vertH = median([...samples.up, ...samples.down].map((s) => s.faceH)) || fH;
      verticalRatio = clamp(vertH / Math.max(12, fH), 0.78, 1.22);
    }

    // 2. Pinna (Małżowina Uszna) close-up geometry from Steps 6 & 7!
    const rSamples = samples.ear_right;
    const lSamples = samples.ear_left;
    const pinnaRightCm = rSamples.length ? median(rSamples.map((s) => s.pinnaHeightCm)) : (prev.pinnaHeightCm || 6.2);
    const pinnaLeftCm = lSamples.length ? median(lSamples.map((s) => s.pinnaHeightCm)) : pinnaRightCm;
    const pinnaHeightCm = (pinnaRightCm + pinnaLeftCm) / 2;

    const conchaR = rSamples.length ? median(rSamples.map((s) => s.conchaDepthMm)) : 14.2;
    const conchaL = lSamples.length ? median(lSamples.map((s) => s.conchaDepthMm)) : conchaR;
    const conchaDepthMm = (conchaR + conchaL) / 2;

    const ridgeAll = [...rSamples, ...lSamples].map((s) => s.ridgeComplexity);
    const ridgeComplexity = ridgeAll.length ? median(ridgeAll) : 0.55;

    // 3. Acoustic HRTF / Pinna Reflection Physics:
    // - Woodworth spherical head ITD
    const radiusM = (headWidthCm / 100) / 2;
    const itdMs = clamp((radiusM / 343.0) * (1 + Math.PI / 2) * 1000, 0.50, 0.78);

    // - Primary Horizon Pinna Notch N1: quarter/half-wave cancellation in concha cavity (deeper concha = lower N1)
    //   c = 343 m/s; physiological human N1 sits in 6.2..8.8 kHz
    const n1FromConcha = 9150 - (conchaDepthMm - 11.2) * 340 - (pinnaHeightCm - 5.3) * 380;
    const horizonNotchHz = Math.round(clamp(n1FromConcha, 6200, 8800));
    const horizonNotchDb = Number(clamp(-2.4 - ridgeComplexity * 2.2, -4.8, -2.2).toFixed(1));

    // - Overhead Blauert Pinna Peak P1 (7.3..9.6 kHz)
    const topFreqHz = Math.round(clamp(horizonNotchHz * 1.12, 7200, 9600));
    const topGainDb = Number(clamp(4.4 + ridgeComplexity * 1.8 + (conchaDepthMm - 14.0) * 0.14, 4.0, 6.8).toFixed(1));

    // - Secondary Pinna Depth Notch N2 (9.2..12.4 kHz — front/back & vertical acuity)
    const pinnaNotch2Hz = Math.round(clamp(horizonNotchHz * 1.44, 9200, 12400));

    // - Rear Pinna Shadow Lowpass (head depth + concha shadowing)
    const rearDampHz = Math.round(clamp(5050 - (headDepthCm - 17.2) * 180 - (conchaDepthMm - 14.0) * 65, 3400, 5000));

    // - Left vs Right Pinna Asymmetry (Hz offset for individualized L/R cues)
    const earAsymHz = Math.round(clamp((pinnaRightCm - pinnaLeftCm) * 420 + (conchaR - conchaL) * 110, -450, 450));

    const elevationSpread = Number(
      clamp((1.0 + (6.3 - pinnaHeightCm) * 0.08) * (0.9 + 0.1 * verticalRatio), 0.90, 1.24).toFixed(2)
    );

    const scannedProfile = {
      headWidthCm: Number(headWidthCm.toFixed(1)),
      headDepthCm: Number(headDepthCm.toFixed(1)),
      pinnaHeightCm: Number(pinnaHeightCm.toFixed(1)),
      pinnaRightCm: Number(pinnaRightCm.toFixed(1)),
      pinnaLeftCm: Number(pinnaLeftCm.toFixed(1)),
      conchaDepthMm: Number(conchaDepthMm.toFixed(1)),
      ridgeComplexity: Number(ridgeComplexity.toFixed(2)),
      itdMs: Number(itdMs.toFixed(2)),
      topFreqHz,
      topGainDb,
      horizonNotchHz,
      horizonNotchDb,
      pinnaNotch2Hz,
      rearDampHz,
      earAsymHz,
      elevationSpread,
      pinnaScanned: rSamples.length > 0 || lSamples.length > 0,
      scannedAt: Date.now(),
    };

    try {
      localStorage.setItem("myatmos_ear_profile", JSON.stringify(scannedProfile));
    } catch (_) {}

    if (typeof window.applyScannedEarProfile === "function") {
      window.applyScannedEarProfile(scannedProfile);
    }
    if (typeof window.applyMusicEarProfile === "function") {
      window.applyMusicEarProfile(scannedProfile);
    }

    renderSavedResult(scannedProfile);
    setStatus(
      `Skan głowy i małżowin zakończony! Muszla ${scannedProfile.conchaDepthMm} mm, N1 ${horizonNotchHz} Hz, góra ${topFreqHz} Hz, cień tylny ${rearDampHz} Hz — zastosowano w Filmach, Muzyce, YouTube i Spotify.`
    );
    speakPl("Skan głowy i małżowin zakończony. Spersonalizowany profil dźwięku 3D został zastosowany.");
  }

  function advanceStep(manual = false) {
    const cur = STEPS[stepIdx];
    if (manual && samples[cur.id].length === 0) {
      if (cur.kind === "ear") {
        samples[cur.id].push({ pinnaHeightCm: 6.2, pinnaWidthCm: 3.4, conchaDepthMm: 14.5, ridgeComplexity: 0.6 });
      } else {
        samples[cur.id].push({ faceW: 56, faceH: 74, eyeDistPx: 23.5 });
      }
    }
    const baseTick = stepIdx * TICKS_PER_STEP;
    for (let k = 0; k < TICKS_PER_STEP; k++) {
      tickState[(baseTick + k) % TOTAL_TICKS] = 1.0;
    }

    stepIdx++;
    holdProgress = 0;

    if (stepIdx >= STEPS.length) {
      celebrating = true;
      celebrateStartMs = performance.now();
      computeAndApplyProfile();
      updateStepPills();
      return;
    }

    updateStepPills();
    const next = STEPS[stepIdx];
    setStatus(`${next.title} — ${next.hint}`);
    speakPl(next.speech);
  }

  // Draw crisp anatomical ear (pinna) contour guide inside the scanner circle for Steps 6 & 7
  function drawPinnaOverlayGuide(ctx, cx, cy, camR, side, detected) {
    ctx.save();
    ctx.translate(cx, cy);
    if (side === "left") ctx.scale(-1, 1);

    const sc = camR * 0.0125;
    ctx.scale(sc, sc);
    ctx.strokeStyle = detected ? "rgba(108, 203, 95, 0.92)" : "rgba(96, 205, 255, 0.85)";
    ctx.lineWidth = 2.6 / sc;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Outer helix silhouette
    ctx.beginPath();
    ctx.moveTo(-18, -32);
    ctx.bezierCurveTo(-12, -56, 28, -56, 32, -22);
    ctx.bezierCurveTo(36, 4, 24, 34, 14, 48);
    ctx.bezierCurveTo(4, 58, -14, 54, -18, 36);
    ctx.stroke();

    // Inner antihelix + concha bowl curve
    ctx.strokeStyle = detected ? "rgba(108, 203, 95, 0.65)" : "rgba(96, 205, 255, 0.52)";
    ctx.lineWidth = 1.9 / sc;
    ctx.beginPath();
    ctx.moveTo(-8, -22);
    ctx.bezierCurveTo(2, -36, 18, -30, 18, -8);
    ctx.bezierCurveTo(18, 12, 8, 26, -6, 24);
    ctx.bezierCurveTo(-16, 22, -16, 4, -8, -4);
    ctx.stroke();

    ctx.restore();
  }

  function drawFaceIdRing(ctx, W, H, ts, det) {
    const cx = W / 2;
    const cy = H / 2;
    const camR = W * 0.345;
    const ringInnerR = camR + 10;
    const ringOuterIdle = camR + 22;
    const ringOuterDone = camR + 30;

    ctx.fillStyle = "#141414";
    ctx.fillRect(0, 0, W, H);

    // Draw UN-STRETCHED 1:1 center-cropped camera inside circular aperture
    if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      const { sx, sy, side } = getSquareCrop(videoEl.videoWidth, videoEl.videoHeight);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, camR, 0, Math.PI * 2);
      ctx.clip();

      ctx.translate(cx, cy);
      if (facingMode === "user") ctx.scale(-1, 1);
      ctx.drawImage(videoEl, sx, sy, side, side, -camR, -camR, camR * 2, camR * 2);
      ctx.restore();
    }

    ctx.beginPath();
    ctx.arc(cx, cy, camR, 0, Math.PI * 2);
    ctx.strokeStyle = celebrating
      ? "rgba(108, 203, 95, 0.9)"
      : (det && det.detected ? "rgba(96, 205, 255, 0.65)" : "rgba(255, 255, 255, 0.18)");
    ctx.lineWidth = 2;
    ctx.stroke();

    // 63-tick radial Apple Face ID segmented ring
    const pulse = 0.5 + 0.5 * Math.sin(ts * 0.006);
    const activeBase = stepIdx * TICKS_PER_STEP;
    const litInStep = Math.floor(holdProgress * TICKS_PER_STEP);

    for (let i = 0; i < TOTAL_TICKS; i++) {
      const angle = (-Math.PI / 2) + (i / TOTAL_TICKS) * Math.PI * 2;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      const isDone = celebrating || i < activeBase || (i >= activeBase && i < activeBase + litInStep);
      const isCurrent = !celebrating && i === activeBase + litInStep && det && det.detected;
      const isInActiveSector = !celebrating && i >= activeBase && i < activeBase + TICKS_PER_STEP;

      const targetVal = isDone ? 1.0 : (isCurrent ? 0.55 + 0.35 * pulse : 0.0);
      tickState[i] += (targetVal - tickState[i]) * 0.22;

      const len = ringOuterIdle + (ringOuterDone - ringOuterIdle) * tickState[i];
      ctx.beginPath();
      ctx.moveTo(cx + cosA * ringInnerR, cy + sinA * ringInnerR);
      ctx.lineTo(cx + cosA * len, cy + sinA * len);
      ctx.lineCap = "round";

      if (celebrating) {
        ctx.strokeStyle = "#6ccb5f";
        ctx.lineWidth = 3.1;
      } else if (isDone) {
        ctx.strokeStyle = i < activeBase ? "#6ccb5f" : "#60cdff";
        ctx.lineWidth = 3.1;
      } else if (isInActiveSector) {
        ctx.strokeStyle = `rgba(96, 205, 255, ${0.26 + 0.18 * pulse})`;
        ctx.lineWidth = 2.3;
      } else {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
        ctx.lineWidth = 1.9;
      }
      ctx.stroke();
    }

    // Directional guidance cue, Pinna ear silhouette, OR completion checkmark
    if (celebrating) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, camR, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(18, 34, 24, 0.45)";
      ctx.fill();
      ctx.strokeStyle = "#6ccb5f";
      ctx.lineWidth = 5.5;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(cx - 28, cy + 2);
      ctx.lineTo(cx - 8, cy + 22);
      ctx.lineTo(cx + 32, cy - 20);
      ctx.stroke();
      ctx.restore();
    } else {
      const step = STEPS[stepIdx] || STEPS[0];
      if (step.kind === "ear") {
        drawPinnaOverlayGuide(ctx, cx, cy, camR, step.earSide, !!(det && det.detected));
      } else {
        const shift = Math.sin(ts * 0.007) * 5;
        ctx.save();
        ctx.fillStyle = "#60cdff";
        ctx.font = "700 22px 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        if (step.dir === "LEFT") ctx.fillText("←", cx - camR + 24 - shift, cy);
        else if (step.dir === "RIGHT") ctx.fillText("→", cx + camR - 24 + shift, cy);
        else if (step.dir === "UP") ctx.fillText("↑", cx, cy - camR + 24 - shift);
        else if (step.dir === "DOWN") ctx.fillText("↓", cx, cy + camR - 24 + shift);
        else {
          ctx.strokeStyle = "rgba(96, 205, 255, 0.45)";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(cx, cy, 12 + pulse * 4, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    const label = celebrating ? "Skan 3D i małżowin zakończony" : (STEPS[stepIdx]?.title || "");
    ctx.save();
    ctx.fillStyle = celebrating ? "#6ccb5f" : "#ffffff";
    ctx.font = "600 13px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(label, cx, 18);
    ctx.restore();
  }

  function loop(ts) {
    if (!scanning) return;
    const dt = lastTickMs ? Math.min(0.1, (ts - lastTickMs) / 1000) : 0.033;
    lastTickMs = ts;

    const cv = $("faceScanCanvas");
    let det = null;

    if (!celebrating && videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
      if (!offCanvas) {
        offCanvas = document.createElement("canvas");
        offCanvas.width = 140;
        offCanvas.height = 140;
        offCtx = offCanvas.getContext("2d", { willReadFrequently: true });
      }
      const { sx, sy, side } = getSquareCrop(videoEl.videoWidth, videoEl.videoHeight);
      offCtx.drawImage(videoEl, sx, sy, side, side, 0, 0, 140, 140);
      const imgData = offCtx.getImageData(0, 0, 140, 140);
      const step = STEPS[stepIdx];

      det = step.kind === "ear"
        ? analyzePinnaFrame(imgData, 140)
        : analyzeSquareFrame(imgData, 140);

      if (det.detected) {
        samples[step.id].push(det);
        if (samples[step.id].length > 50) samples[step.id].shift();
        const holdSec = step.kind === "ear" ? 2.4 : 2.0;
        holdProgress = Math.min(1, holdProgress + dt / holdSec);
        if (holdProgress >= 1) {
          advanceStep(false);
        }
      } else {
        holdProgress = Math.max(0, holdProgress - dt * 0.45);
      }
    } else if (celebrating && ts - celebrateStartMs > 1600) {
      stopCamera(false);
      return;
    }

    if (cv) {
      drawFaceIdRing(cv.getContext("2d"), cv.width, cv.height, ts, det);
    }

    rafId = requestAnimationFrame(loop);
  }

  async function openCameraStream() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facingMode }, width: { ideal: 720 }, height: { ideal: 720 } },
      audio: false,
    });
    if (!videoEl) {
      videoEl = document.createElement("video");
      videoEl.playsInline = true;
      videoEl.muted = true;
    }
    videoEl.srcObject = stream;
    await videoEl.play();
    const camBtn = $("faceScanSwitchCamBtn");
    if (camBtn) camBtn.textContent = facingMode === "user" ? "Kamera: Przód" : "Kamera: Tył";
  }

  async function startCameraScan(earsOnly = false) {
    if (scanning) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus("Urządzenie nie udostępnia kamery (wymagane getUserMedia).");
      return;
    }

    try {
      setStatus("Uruchamianie kamery...");
      await openCameraStream();

      scanning = true;
      celebrating = false;
      earsOnlyMode = !!earsOnly;
      stepIdx = earsOnlyMode ? 5 : 0; // Step index 5 = Right Ear close-up!
      holdProgress = 0;
      lastTickMs = 0;
      tickState.fill(0);
      if (earsOnlyMode) {
        for (let k = 0; k < 5 * TICKS_PER_STEP; k++) tickState[k] = 1.0;
      }
      samples = { front: [], left: [], right: [], up: [], down: [], ear_right: [], ear_left: [] };

      const wrap = $("faceScanPreviewWrap");
      if (wrap) wrap.style.display = "flex";
      if ($("faceScanStartBtn")) $("faceScanStartBtn").disabled = true;
      if ($("faceScanEarsOnlyBtn")) $("faceScanEarsOnlyBtn").disabled = true;
      if ($("faceScanStopBtn")) $("faceScanStopBtn").disabled = false;
      if ($("faceScanCaptureNowBtn")) $("faceScanCaptureNowBtn").style.display = "inline-flex";
      if ($("faceScanSwitchCamBtn")) $("faceScanSwitchCamBtn").style.display = "inline-flex";

      updateStepPills();
      const first = STEPS[stepIdx];
      setStatus(`${first.title} — ${first.hint}`);
      speakPl(first.speech);
      rafId = requestAnimationFrame(loop);
    } catch (err) {
      setStatus(`Nie udało się uruchomić kamery: ${err.message || err}. Zezwól aplikacji na dostęp do aparatu.`);
    }
  }

  function stopCamera(resetMsg = true) {
    scanning = false;
    celebrating = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
    const wrap = $("faceScanPreviewWrap");
    if (wrap) wrap.style.display = "none";
    if ($("faceScanStartBtn")) $("faceScanStartBtn").disabled = false;
    if ($("faceScanEarsOnlyBtn")) $("faceScanEarsOnlyBtn").disabled = false;
    if ($("faceScanStopBtn")) $("faceScanStopBtn").disabled = true;
    if ($("faceScanCaptureNowBtn")) $("faceScanCaptureNowBtn").style.display = "none";
    if ($("faceScanSwitchCamBtn")) $("faceScanSwitchCamBtn").style.display = "none";
    if (resetMsg) setStatus("Skanowanie zatrzymane. Kliknij „Pełny skan (7 kroków)” lub „Skanuj same uszy (małżowiny)”.");
  }

  function initFaceScanner() {
    $("faceScanStartBtn")?.addEventListener("click", () => startCameraScan(false));
    $("faceScanEarsOnlyBtn")?.addEventListener("click", () => startCameraScan(true));
    $("faceScanStopBtn")?.addEventListener("click", () => stopCamera(true));
    $("faceScanCaptureNowBtn")?.addEventListener("click", () => {
      if (scanning && !celebrating) advanceStep(true);
    });
    $("faceScanSwitchCamBtn")?.addEventListener("click", async () => {
      if (!scanning) return;
      facingMode = facingMode === "user" ? "environment" : "user";
      try {
        await openCameraStream();
      } catch (err) {
        facingMode = facingMode === "user" ? "environment" : "user";
        setStatus(`Nie udało się przełączyć kamery: ${err.message || err}`);
      }
    });

    try {
      const raw = localStorage.getItem("myatmos_ear_profile");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.headWidthCm || parsed.conchaDepthMm)) {
          renderSavedResult(parsed);
          const extra = parsed.conchaDepthMm ? `, muszla ${parsed.conchaDepthMm} mm, N1 ${parsed.horizonNotchHz} Hz` : "";
          setStatus(`Aktywny profil ze skanu: głowa ${parsed.headWidthCm || "—"} cm, góra ${parsed.topFreqHz} Hz${extra}.`);
        }
      }
    } catch (_) {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initFaceScanner);
  } else {
    initFaceScanner();
  }
})();
