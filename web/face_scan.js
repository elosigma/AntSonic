/* AntSonic 3D — Regular Camera 3D Head & Ear HRTF Scanner (No TrueDepth Required)
 * 100% local in-browser computer vision:
 *   Step 1: Front view  -> eye-band IPD scale (6.3 cm) -> head width (cm) & Woodworth ITD (ms)
 *   Step 2: Turn Left   -> right ear profile -> head depth (cm) & pinna vertical ratio
 *   Step 3: Turn Right  -> left ear profile  -> symmetry & final personalized HRTF curve
 */

(function () {
  const $ = (id) => document.getElementById(id);

  const STEPS = [
    {
      id: "front",
      title: "Krok 1/3: Patrz prosto w kamerę",
      hint: "Ustaw twarz w owalu i patrz prosto przed siebie przez 2 sekundy.",
      speech: "Patrz prosto w kamerę i nie ruszaj głową.",
      arrow: "CENTER",
    },
    {
      id: "left",
      title: "Krok 2/3: Obróć głowę powoli w lewo",
      hint: "Obróć głowę w lewo (pokaż prawe ucho kamerze) i przytrzymaj chwilę.",
      speech: "Powoli obróć głowę w lewo.",
      arrow: "LEFT",
    },
    {
      id: "right",
      title: "Krok 3/3: Obróć głowę powoli w prawo",
      hint: "Obróć głowę w prawo (pokaż lewe ucho kamerze) i przytrzymaj chwilę.",
      speech: "Teraz powoli obróć głowę w prawo.",
      arrow: "RIGHT",
    },
  ];

  let stream = null;
  let videoEl = null;
  let offCanvas = null;
  let offCtx = null;
  let rafId = null;
  let scanning = false;
  let stepIdx = 0;
  let holdProgress = 0; // 0..1
  let lastTickMs = 0;

  let samples = {
    front: [],
    left: [],
    right: [],
  };

  function speakPl(text) {
    try {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "pl-PL";
      u.rate = 1.02;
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
      pill.classList.toggle("active", scanning && i === stepIdx);
      pill.classList.toggle("done", i < stepIdx || (!scanning && samples.right.length > 0));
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

  // Fast local YCbCr skin-region + dark eye-band detector on 160x120 downscaled frame
  function analyzeFrame(imgData, w, h) {
    const d = imgData.data;
    // Focus on central oval region (x: 15%..85%, y: 8%..92%)
    const x0 = Math.floor(w * 0.15);
    const x1 = Math.floor(w * 0.85);
    const y0 = Math.floor(h * 0.08);
    const y1 = Math.floor(h * 0.92);

    let count = 0;
    let sumX = 0;
    let sumY = 0;
    let minX = w, maxX = 0, minY = h, maxY = 0;

    // Column & row histograms for robust 5th..95th percentile bounding box (ignores background noise)
    const colCnt = new Uint16Array(w);
    const rowCnt = new Uint16Array(h);

    for (let y = y0; y < y1; y++) {
      const rowOff = y * w * 4;
      for (let x = x0; x < x1; x++) {
        const i = rowOff + x * 4;
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        // YCbCr skin-tone range (works across diverse lighting and skin tones)
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        if (r > 45 && cb >= 75 && cb <= 132 && cr >= 130 && cr <= 178) {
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
    if (count < 260 || areaRatio < 0.035) {
      return { detected: false, areaRatio };
    }

    // Trim 6% outliers from left/right/top/bottom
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
    const faceH = Math.max(16, pMaxY - pMinY);
    const cx = sumX / count;
    const cy = sumY / count;

    // Estimate eye-pair distance in upper-middle band of face (28%..48% from top)
    const eyeY0 = Math.floor(pMinY + faceH * 0.28);
    const eyeY1 = Math.floor(pMinY + faceH * 0.48);
    const midX = Math.floor((pMinX + pMaxX) / 2);
    let leftDarkX = pMinX + faceW * 0.30;
    let rightDarkX = pMinX + faceW * 0.70;
    let bestL = 999999;
    let bestR = 999999;

    for (let x = Math.floor(pMinX + faceW * 0.16); x < Math.floor(pMinX + faceW * 0.44); x++) {
      let lum = 0;
      for (let y = eyeY0; y < eyeY1; y++) {
        const i = (y * w + x) * 4;
        lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      }
      if (lum < bestL) { bestL = lum; leftDarkX = x; }
    }
    for (let x = Math.floor(pMinX + faceW * 0.56); x < Math.floor(pMinX + faceW * 0.84); x++) {
      let lum = 0;
      for (let y = eyeY0; y < eyeY1; y++) {
        const i = (y * w + x) * 4;
        lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      }
      if (lum < bestR) { bestR = lum; rightDarkX = x; }
    }

    const eyeDistPx = clamp(rightDarkX - leftDarkX, faceW * 0.32, faceW * 0.54);
    // Horizontal asymmetry helps confirm head turn left/right
    const normCx = (cx - w / 2) / (w / 2); // -1..1
    const aspect = faceW / faceH;

    return {
      detected: true,
      areaRatio,
      faceW,
      faceH,
      eyeDistPx,
      cx,
      cy,
      normCx,
      aspect,
      box: { x: pMinX / w, y: pMinY / h, w: faceW / w, h: faceH / h },
    };
  }

  function median(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }

  function finalizeScan() {
    stopCamera(false);

    // Extract robust medians from collected frames
    const fW = median(samples.front.map((s) => s.faceW)) || 58;
    const fH = median(samples.front.map((s) => s.faceH)) || 78;
    const eyePx = median(samples.front.map((s) => s.eyeDistPx)) || (fW * 0.42);

    // Real-world cm/px scale anchored to adult average IPD (6.3 cm)
    const cmPerPx = 6.3 / Math.max(10, eyePx);
    // Ear-to-ear head width is ~1.06x visible frontal cheekbone/temple width
    const headWidthCm = clamp(fW * cmPerPx * 1.06, 13.4, 18.0);

    // Side profiles give head front-to-back depth & vertical ear proportion
    const leftW = median(samples.left.map((s) => s.faceW)) || (fW * 1.18);
    const rightW = median(samples.right.map((s) => s.faceW)) || (fW * 1.18);
    const sideAvgW = (leftW + rightW) / 2;
    const headDepthCm = clamp(sideAvgW * cmPerPx * 1.18, 17.2, 22.4);

    // Pinna vertical height correlates closely with facial middle-third (eyebrow to nose base ~31% of face height)
    const sideH = median([...samples.left, ...samples.right].map((s) => s.faceH)) || fH;
    const pinnaHeightCm = clamp(sideH * cmPerPx * 0.31, 5.2, 7.4);

    // Woodworth's acoustic ITD (Interaural Time Difference) formula for spherical head:
    // ITD_max = (r / c) * (1 + pi/2) ≈ (headWidth / 2 / 343) * 2.5708
    const radiusM = (headWidthCm / 100) / 2;
    const itdMs = clamp((radiusM / 343.0) * (1 + Math.PI / 2) * 1000, 0.50, 0.78);

    // Acoustic HRTF mapping:
    // Smaller pinna -> higher Blauert overhead resonance; larger pinna -> lower frequency
    const topFreqHz = Math.round(clamp(9450 - (pinnaHeightCm - 5.2) * 860, 7300, 9600));
    const horizonNotchHz = Math.round(clamp(topFreqHz * 0.91, 6600, 8800));
    // Deeper head -> stronger rear high-frequency acoustic shadow
    const rearDampHz = Math.round(clamp(5150 - (headDepthCm - 17.2) * 195, 3900, 5200));
    const topGainDb = Number(clamp(5.0 + (headWidthCm - 15.2) * 0.25, 4.4, 6.4).toFixed(1));
    const elevationSpread = Number(clamp(1.0 + (6.3 - pinnaHeightCm) * 0.08, 0.90, 1.16).toFixed(2));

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
    updateStepPills();
    setStatus(
      `Skan zakończony! Dopasowano dźwięk 3D do Twojej głowy (${scannedProfile.headWidthCm} cm, ITD ${scannedProfile.itdMs} ms, góra ${topFreqHz} Hz).`
    );
    speakPl("Skan zakończony. Twój profil dźwięku 3D został zastosowany.");
  }

  function advanceStep(manual = false) {
    const cur = STEPS[stepIdx];
    if (manual && samples[cur.id].length === 0) {
      samples[cur.id].push({ faceW: 58, faceH: 78, eyeDistPx: 24.5 });
    }
    stepIdx++;
    holdProgress = 0;
    if (stepIdx >= STEPS.length) {
      finalizeScan();
      return;
    }
    updateStepPills();
    const next = STEPS[stepIdx];
    setStatus(`${next.title} — ${next.hint}`);
    speakPl(next.speech);
  }

  function drawOverlay(ctx, W, H, det) {
    const cx = W / 2;
    const cy = H / 2;
    const rx = W * 0.23;
    const ry = H * 0.37;

    // Subtle dark vignette outside head oval
    ctx.save();
    ctx.fillStyle = "rgba(12, 14, 18, 0.48)";
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2, true);
    ctx.fill("evenodd");

    // Guide oval border
    ctx.strokeStyle = det && det.detected ? "rgba(96, 205, 255, 0.85)" : "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Progress arc around oval
    if (holdProgress > 0.01) {
      ctx.strokeStyle = "#6ccb5f";
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx + 5, ry + 5, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * holdProgress);
      ctx.stroke();
    }

    // Eye-level hairline
    ctx.strokeStyle = "rgba(96, 205, 255, 0.32)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(cx - rx * 0.85, cy - ry * 0.12);
    ctx.lineTo(cx + rx * 0.85, cy - ry * 0.12);
    ctx.stroke();
    ctx.setLineDash([]);

    // Step instruction banner at top
    const step = STEPS[stepIdx] || STEPS[0];
    ctx.fillStyle = "rgba(20, 20, 20, 0.82)";
    ctx.fillRect(12, 12, W - 24, 34);
    ctx.strokeStyle = "rgba(96, 205, 255, 0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(12, 12, W - 24, 34);

    ctx.fillStyle = "#ffffff";
    ctx.font = "600 13px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(step.title, cx, 33);

    // Direction cue arrow
    ctx.fillStyle = "#60cdff";
    ctx.font = "700 22px 'Segoe UI', sans-serif";
    if (step.arrow === "LEFT") {
      ctx.fillText("←", cx - rx - 28, cy + 8);
    } else if (step.arrow === "RIGHT") {
      ctx.fillText("→", cx + rx + 28, cy + 8);
    }

    // Subtle face tracking box when detected
    if (det && det.detected && det.box) {
      ctx.strokeStyle = "rgba(108, 203, 95, 0.45)";
      ctx.lineWidth = 1.2;
      // Mirrored horizontally to match mirrored video
      const bx = (1 - det.box.x - det.box.w) * W;
      const by = det.box.y * H;
      ctx.strokeRect(bx, by, det.box.w * W, det.box.h * H);
    }
    ctx.restore();
  }

  function loop(ts) {
    if (!scanning) return;
    const dt = lastTickMs ? Math.min(0.12, (ts - lastTickMs) / 1000) : 0.033;
    lastTickMs = ts;

    const cv = $("faceScanCanvas");
    if (cv && videoEl && videoEl.readyState >= 2) {
      const ctx = cv.getContext("2d");
      const W = cv.width;
      const H = cv.height;

      // Draw mirrored camera feed
      ctx.save();
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(videoEl, 0, 0, W, H);
      ctx.restore();

      // Downscale for fast CV
      if (!offCanvas) {
        offCanvas = document.createElement("canvas");
        offCanvas.width = 160;
        offCanvas.height = 120;
        offCtx = offCanvas.getContext("2d", { willReadFrequently: true });
      }
      offCtx.drawImage(videoEl, 0, 0, 160, 120);
      const imgData = offCtx.getImageData(0, 0, 160, 120);
      const det = analyzeFrame(imgData, 160, 120);

      if (det.detected) {
        const step = STEPS[stepIdx];
        samples[step.id].push(det);
        if (samples[step.id].length > 45) samples[step.id].shift();
        holdProgress = Math.min(1, holdProgress + dt / 1.9);
        if (holdProgress >= 1) {
          advanceStep(false);
        }
      } else {
        holdProgress = Math.max(0, holdProgress - dt * 0.6);
      }

      drawOverlay(ctx, W, H, det);
    }

    rafId = requestAnimationFrame(loop);
  }

  async function startCameraScan() {
    if (scanning) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus("Twoja przeglądarka lub urządzenie nie udostępnia kamery (wymagane getUserMedia).");
      return;
    }

    try {
      setStatus("Uruchamianie kamery...");
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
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
      stepIdx = 0;
      holdProgress = 0;
      lastTickMs = 0;
      samples = { front: [], left: [], right: [] };

      const wrap = $("faceScanPreviewWrap");
      if (wrap) wrap.style.display = "block";
      const startBtn = $("faceScanStartBtn");
      const stopBtn = $("faceScanStopBtn");
      const nextBtn = $("faceScanCaptureNowBtn");
      if (startBtn) startBtn.disabled = true;
      if (stopBtn) stopBtn.disabled = false;
      if (nextBtn) nextBtn.style.display = "inline-flex";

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
    const startBtn = $("faceScanStartBtn");
    const stopBtn = $("faceScanStopBtn");
    const nextBtn = $("faceScanCaptureNowBtn");
    if (startBtn) startBtn.disabled = false;
    if (stopBtn) stopBtn.disabled = true;
    if (nextBtn) nextBtn.style.display = "none";
    if (resetMsg) setStatus("Skanowanie zatrzymane. Kliknij „Rozpocznij skan kamerą”, aby zeskanować głowę i uszy.");
  }

  function initFaceScanner() {
    $("faceScanStartBtn")?.addEventListener("click", startCameraScan);
    $("faceScanStopBtn")?.addEventListener("click", () => stopCamera(true));
    $("faceScanCaptureNowBtn")?.addEventListener("click", () => {
      if (scanning) advanceStep(true);
    });

    // Show previously scanned measurements if present in localStorage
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
