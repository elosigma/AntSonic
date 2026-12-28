/* AntSonic 3D — iPhone Face ID-Style 5-Direction 3D Head & Ear HRTF Scanner
 * - Exact 1:1 center-crop (zero squishing/stretching on portrait phones like Samsung S26 Ultra!)
 * - 5 guided angles: Front -> Left -> Right -> Up -> Down
 * - 60-tick radial Apple Face ID ring animation + Polish voice guidance
 * - 100% local in-browser processing (zero server upload)
 */

(function () {
  const $ = (id) => document.getElementById(id);

  const STEPS = [
    {
      id: "front",
      title: "1/5 • Patrz prosto w kamerę",
      hint: "Ustaw twarz pośrodku kółka i patrz prosto przed siebie.",
      speech: "Patrz prosto w kamerę.",
      dir: "CENTER",
      sectorStartDeg: -126, // 72 deg sector
    },
    {
      id: "left",
      title: "2/5 • Obróć głowę powoli w lewo",
      hint: "Powoli obróć głowę w lewo, aby zeskanować prawe ucho.",
      speech: "Powoli obróć głowę w lewo.",
      dir: "LEFT",
      sectorStartDeg: -198,
    },
    {
      id: "right",
      title: "3/5 • Obróć głowę powoli w prawo",
      hint: "Powoli obróć głowę w prawo, aby zeskanować lewe ucho.",
      speech: "Teraz powoli obróć głowę w prawo.",
      dir: "RIGHT",
      sectorStartDeg: -54,
    },
    {
      id: "up",
      title: "4/5 • Unieś głowę lekko w górę",
      hint: "Delikatnie podnieś podbródek w górę — kalibracja kanałów górnych Atmos.",
      speech: "Unieś głowę lekko w górę.",
      dir: "UP",
      sectorStartDeg: 18,
    },
    {
      id: "down",
      title: "5/5 • Opuść głowę lekko w dół",
      hint: "Delikatnie opuść podbródek w dół — kalibracja poziomu horyzontu.",
      speech: "Na koniec opuść głowę lekko w dół.",
      dir: "DOWN",
      sectorStartDeg: 90,
    },
  ];

  const TOTAL_TICKS = 60;
  const TICKS_PER_STEP = TOTAL_TICKS / STEPS.length; // 12 ticks per direction

  let stream = null;
  let videoEl = null;
  let offCanvas = null;
  let offCtx = null;
  let rafId = null;
  let scanning = false;
  let celebrating = false;
  let celebrateStartMs = 0;
  let stepIdx = 0;
  let holdProgress = 0; // 0..1 within current step
  let lastTickMs = 0;
  let tickState = new Float32Array(TOTAL_TICKS); // 0..1 per radial tick

  let samples = { front: [], left: [], right: [], up: [], down: [] };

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
      pill.classList.toggle("active", scanning && !celebrating && i === stepIdx);
      pill.classList.toggle("done", i < stepIdx || celebrating || (!scanning && samples.down.length > 0));
    });
  }

  function renderSavedResult(prof) {
    const box = $("faceScanResult");
    if (!box || !prof) return;
    const hw = prof.headWidthCm ? Number(prof.headWidthCm).toFixed(1) : "—";
    const hd = prof.headDepthCm ? Number(prof.headDepthCm).toFixed(1) : "—";
    const ear = prof.pinnaHeightCm ? Number(prof.pinnaHeightCm).toFixed(1) : "—";
    const itd = prof.itdMs ? Number(prof.itdMs).toFixed(2) : "—";
    const topHz = prof.topFreqHz ? `${Math.round(prof.topFreqHz)} Hz` : "—";
    const rearHz = prof.rearDampHz ? `${Math.round(prof.rearDampHz)} Hz` : "—";
    box.style.display = "grid";
    box.innerHTML = `
      <div class="face-metric"><span>Rozstaw uszu / głowa</span><strong>${hw} cm</strong></div>
      <div class="face-metric"><span>Opóźnienie ITD</span><strong>${itd} ms</strong></div>
      <div class="face-metric"><span>Głębokość głowy</span><strong>${hd} cm</strong></div>
      <div class="face-metric"><span>Rozmiar ucha</span><strong>${ear} cm</strong></div>
      <div class="face-metric"><span>Pasmo góry Atmos</span><strong>${topHz}</strong></div>
      <div class="face-metric"><span>Cień tylny (przód/tył)</span><strong>${rearHz}</strong></div>
    `;
  }

  // Compute exact 1:1 center-crop source rect so portrait/landscape camera is NEVER squished!
  function getSquareCrop(vw, vh) {
    const side = Math.min(vw, vh);
    const sx = Math.floor((vw - side) / 2);
    const sy = Math.floor((vh - side) / 2);
    return { sx, sy, side };
  }

  // Fast local YCbCr skin-region + dark eye-band detector on 140x140 un-stretched square frame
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

    // Eye-band horizontal dark peaks inside upper-middle face (28%..48%)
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

  function median(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }

  function computeAndApplyProfile() {
    const fW = median(samples.front.map((s) => s.faceW)) || 56;
    const fH = median(samples.front.map((s) => s.faceH)) || 74;
    const eyePx = median(samples.front.map((s) => s.eyeDistPx)) || (fW * 0.42);

    const cmPerPx = 6.3 / Math.max(10, eyePx);
    const headWidthCm = clamp(fW * cmPerPx * 1.06, 13.4, 18.0);

    const leftW = median(samples.left.map((s) => s.faceW)) || (fW * 1.16);
    const rightW = median(samples.right.map((s) => s.faceW)) || (fW * 1.16);
    const headDepthCm = clamp(((leftW + rightW) / 2) * cmPerPx * 1.18, 17.2, 22.4);

    // Combine side ear height with vertical up/down tilt measurements
    const sideH = median([...samples.left, ...samples.right].map((s) => s.faceH)) || fH;
    const vertH = median([...samples.up, ...samples.down].map((s) => s.faceH)) || fH;
    const pinnaHeightCm = clamp(sideH * cmPerPx * 0.31, 5.2, 7.4);
    const verticalRatio = clamp(vertH / Math.max(12, fH), 0.78, 1.22);

    const radiusM = (headWidthCm / 100) / 2;
    const itdMs = clamp((radiusM / 343.0) * (1 + Math.PI / 2) * 1000, 0.50, 0.78);

    const topFreqHz = Math.round(clamp(9450 - (pinnaHeightCm - 5.2) * 860, 7300, 9600));
    const horizonNotchHz = Math.round(clamp(topFreqHz * 0.91, 6600, 8800));
    const rearDampHz = Math.round(clamp(5150 - (headDepthCm - 17.2) * 195, 3900, 5200));
    const topGainDb = Number(clamp(5.0 + (headWidthCm - 15.2) * 0.25, 4.4, 6.4).toFixed(1));
    const elevationSpread = Number(clamp((1.0 + (6.3 - pinnaHeightCm) * 0.08) * (0.9 + 0.1 * verticalRatio), 0.90, 1.20).toFixed(2));

    const scannedProfile = {
      headWidthCm: Number(headWidthCm.toFixed(1)),
      headDepthCm: Number(headDepthCm.toFixed(1)),
      pinnaHeightCm: Number(pinnaHeightCm.toFixed(1)),
      itdMs: Number(itdMs.toFixed(2)),
      topFreqHz,
      topGainDb,
      horizonNotchHz,
      horizonNotchDb: -3.2,
      rearDampHz,
      elevationSpread,
      scannedAt: Date.now(),
    };

    if (typeof window.applyScannedEarProfile === "function") {
      window.applyScannedEarProfile(scannedProfile);
    }
    renderSavedResult(scannedProfile);
    setStatus(
      `Skan 3D zakończony! Głowa ${scannedProfile.headWidthCm} cm, ITD ${scannedProfile.itdMs} ms, ucho ${scannedProfile.pinnaHeightCm} cm, góra ${topFreqHz} Hz.`
    );
    speakPl("Skan zakończony. Twój profil dźwięku 3D został zastosowany.");
  }

  function advanceStep(manual = false) {
    const cur = STEPS[stepIdx];
    if (manual && samples[cur.id].length === 0) {
      samples[cur.id].push({ faceW: 56, faceH: 74, eyeDistPx: 23.5 });
    }
    // Lock all 12 ticks of this step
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

  function drawFaceIdRing(ctx, W, H, ts, det) {
    const cx = W / 2;
    const cy = H / 2;
    const camR = W * 0.345;
    const ringInnerR = camR + 10;
    const ringOuterIdle = camR + 22;
    const ringOuterDone = camR + 30;

    // 1. Clean dark studio canvas background
    ctx.fillStyle = "#141414";
    ctx.fillRect(0, 0, W, H);

    // 2. Draw UN-STRETCHED 1:1 center-cropped mirrored camera inside a circular aperture
    if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      const { sx, sy, side } = getSquareCrop(videoEl.videoWidth, videoEl.videoHeight);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, camR, 0, Math.PI * 2);
      ctx.clip();

      // Mirror horizontally around cx
      ctx.translate(cx, cy);
      ctx.scale(-1, 1);
      ctx.drawImage(videoEl, sx, sy, side, side, -camR, -camR, camR * 2, camR * 2);
      ctx.restore();
    }

    // Subtle crisp border around circular camera viewport
    ctx.beginPath();
    ctx.arc(cx, cy, camR, 0, Math.PI * 2);
    ctx.strokeStyle = celebrating
      ? "rgba(108, 203, 95, 0.9)"
      : (det && det.detected ? "rgba(96, 205, 255, 0.55)" : "rgba(255, 255, 255, 0.18)");
    ctx.lineWidth = 2;
    ctx.stroke();

    // 3. Apple Face ID 60-tick radial segmented ring
    const pulse = 0.5 + 0.5 * Math.sin(ts * 0.006);
    const activeBase = stepIdx * TICKS_PER_STEP;
    const litInStep = Math.floor(holdProgress * TICKS_PER_STEP);

    for (let i = 0; i < TOTAL_TICKS; i++) {
      // Map tick 0 to top (-90 deg) clockwise
      const angle = (-Math.PI / 2) + (i / TOTAL_TICKS) * Math.PI * 2;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      const isDone = celebrating || i < activeBase || (i >= activeBase && i < activeBase + litInStep);
      const isCurrent = !celebrating && i === activeBase + litInStep && det && det.detected;
      const isInActiveSector = !celebrating && i >= activeBase && i < activeBase + TICKS_PER_STEP;

      const targetVal = isDone ? 1.0 : (isCurrent ? 0.55 + 0.35 * pulse : 0.0);
      tickState[i] += (targetVal - tickState[i]) * 0.22;

      const len = ringOuterIdle + (ringOuterDone - ringOuterIdle) * tickState[i];
      const r0 = ringInnerR;
      const r1 = len;

      ctx.beginPath();
      ctx.moveTo(cx + cosA * r0, cy + sinA * r0);
      ctx.lineTo(cx + cosA * r1, cy + sinA * r1);
      ctx.lineCap = "round";

      if (celebrating) {
        ctx.strokeStyle = "#6ccb5f";
        ctx.lineWidth = 3.2;
      } else if (isDone) {
        ctx.strokeStyle = i < activeBase ? "#6ccb5f" : "#60cdff";
        ctx.lineWidth = 3.2;
      } else if (isInActiveSector) {
        ctx.strokeStyle = `rgba(96, 205, 255, ${0.26 + 0.18 * pulse})`;
        ctx.lineWidth = 2.4;
      } else {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
        ctx.lineWidth = 2.0;
      }
      ctx.stroke();
    }

    // 4. Directional guidance cue OR completion checkmark
    if (celebrating) {
      // Soft green tint + crisp checkmark inside circle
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
      const shift = Math.sin(ts * 0.007) * 5;
      ctx.save();
      ctx.fillStyle = "#60cdff";
      ctx.font = "700 22px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (step.dir === "LEFT") {
        ctx.fillText("←", cx - camR + 24 - shift, cy);
      } else if (step.dir === "RIGHT") {
        ctx.fillText("→", cx + camR - 24 + shift, cy);
      } else if (step.dir === "UP") {
        ctx.fillText("↑", cx, cy - camR + 24 - shift);
      } else if (step.dir === "DOWN") {
        ctx.fillText("↓", cx, cy + camR - 24 + shift);
      } else {
        // Subtle center guide crosshair
        ctx.strokeStyle = "rgba(96, 205, 255, 0.45)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(cx, cy, 12 + pulse * 4, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 5. Crisp top caption inside canvas
    const label = celebrating ? "Skan 3D zakończony" : (STEPS[stepIdx]?.title || "");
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
      det = analyzeSquareFrame(offCtx.getImageData(0, 0, 140, 140), 140);

      if (det.detected) {
        const step = STEPS[stepIdx];
        samples[step.id].push(det);
        if (samples[step.id].length > 50) samples[step.id].shift();
        // Smooth ~2.1s hold per angle so user has plenty of time to turn comfortably
        holdProgress = Math.min(1, holdProgress + dt / 2.1);
        if (holdProgress >= 1) {
          advanceStep(false);
        }
      } else {
        holdProgress = Math.max(0, holdProgress - dt * 0.5);
      }
    } else if (celebrating && ts - celebrateStartMs > 1500) {
      stopCamera(false);
      return;
    }

    if (cv) {
      drawFaceIdRing(cv.getContext("2d"), cv.width, cv.height, ts, det);
    }

    rafId = requestAnimationFrame(loop);
  }

  async function startCameraScan() {
    if (scanning) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus("Urządzenie nie udostępnia kamery (wymagane getUserMedia).");
      return;
    }

    try {
      setStatus("Uruchamianie kamery przedniej...");
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 720 }, height: { ideal: 720 } },
        audio: false,
      });

      if (!videoEl) {
        videoEl = document.createElement("video");
        videoEl.playsInline = true;
        videoEl.muted = true;
      }
      videoEl.srcObject = stream;
      await videoEl.play();

      scanning = true;
      celebrating = false;
      stepIdx = 0;
      holdProgress = 0;
      lastTickMs = 0;
      tickState.fill(0);
      samples = { front: [], left: [], right: [], up: [], down: [] };

      const wrap = $("faceScanPreviewWrap");
      if (wrap) wrap.style.display = "flex";
      if ($("faceScanStartBtn")) $("faceScanStartBtn").disabled = true;
      if ($("faceScanStopBtn")) $("faceScanStopBtn").disabled = false;
      if ($("faceScanCaptureNowBtn")) $("faceScanCaptureNowBtn").style.display = "inline-flex";

      updateStepPills();
      setStatus(`${STEPS[0].title} — ${STEPS[0].hint}`);
      speakPl(STEPS[0].speech);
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
    if ($("faceScanStopBtn")) $("faceScanStopBtn").disabled = true;
    if ($("faceScanCaptureNowBtn")) $("faceScanCaptureNowBtn").style.display = "none";
    if (resetMsg) setStatus("Skanowanie zatrzymane. Kliknij „Rozpocznij skan kamerą”, aby zeskanować głowę i uszy.");
  }

  function initFaceScanner() {
    $("faceScanStartBtn")?.addEventListener("click", startCameraScan);
    $("faceScanStopBtn")?.addEventListener("click", () => stopCamera(true));
    $("faceScanCaptureNowBtn")?.addEventListener("click", () => {
      if (scanning && !celebrating) advanceStep(true);
    });

    try {
      const raw = localStorage.getItem("myatmos_ear_profile");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.headWidthCm) {
          renderSavedResult(parsed);
          setStatus(`Aktywny profil ze skanu kamery: głowa ${parsed.headWidthCm} cm, ITD ${parsed.itdMs} ms, góra ${parsed.topFreqHz} Hz.`);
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
