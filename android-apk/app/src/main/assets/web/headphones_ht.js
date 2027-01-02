/* AntSonic 3D — Headphones AutoEQ Profiles + Live 3D Head Tracking Controller */

(function () {
  const $ = (id) => document.getElementById(id);

  const PROFILES = [
    { key: "flat",       name: "Domyślny (Flat)",          sub: "Neutralne pasmo bez korekcji" },
    { key: "xm5",        name: "Sony WH-1000XM5",          sub: "Czystszy bas + wyraźna góra" },
    { key: "xm4",        name: "Sony WH-1000XM4",          sub: "Kontrola sub-basu + detale" },
    { key: "airpods2",   name: "Apple AirPods Pro 2",      sub: "Przestrzenna scena + wokal" },
    { key: "buds3pro",   name: "Samsung Galaxy Buds3 Pro", sub: "Zbalansowane kino 5.1.2" },
    { key: "hyperx2",    name: "HyperX Cloud II",          sub: "Wygładzona góra + głębia" },
    { key: "hd600",      name: "Sennheiser HD 600",        sub: "Podbicie sub-basu + lekkość" },
    { key: "dt770",      name: "Beyerdynamic DT 770 Pro",  sub: "Złagodzony szczyt 8–10 kHz" },
    { key: "jbl",        name: "JBL Tune / Live",          sub: "Mniej dudnienia + czyste dialogi" },
    { key: "cinema_vox", name: "Kino (Głośniejsze dialogi)", sub: "Wzmocnienie mowy 1–4 kHz" },
  ];

  const STORAGE_EQ_KEY = "antsonic_autoeq_profile";
  const STORAGE_HT_KEY = "antsonic_head_tracking";

  let activeEq = localStorage.getItem(STORAGE_EQ_KEY) || "flat";
  let ht = { enabled: false, source: "manual", yaw: 0, pitch: 0, sens: 100 };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_HT_KEY) || "{}");
    if (saved && typeof saved === "object") ht = { ...ht, ...saved };
  } catch (_) {}

  let compassDragging = false;
  let gyroAttached = false;

  function saveHt() {
    try { localStorage.setItem(STORAGE_HT_KEY, JSON.stringify(ht)); } catch (_) {}
  }

  function applyGlobalAutoEq(key) {
    const valid = PROFILES.find((p) => p.key === key) || PROFILES[0];
    activeEq = valid.key;
    try { localStorage.setItem(STORAGE_EQ_KEY, activeEq); } catch (_) {}

    // Sync select in Music tab
    const musicSel = $("musicAutoEqSelect");
    if (musicSel && musicSel.value !== activeEq) {
      musicSel.value = activeEq;
      musicSel.dispatchEvent(new Event("change"));
    }

    // Apply to Movie Player (app.js)
    if (typeof window.applyMovieAutoEq === "function") {
      window.applyMovieAutoEq(activeEq);
    }

    // Update UI badges & cards
    const badge = $("autoEqActiveBadge");
    if (badge) badge.textContent = `Aktywny: ${valid.name}`;
    const topLabel = $("topbarAutoEqLabel");
    if (topLabel) topLabel.textContent = `Słuchawki: ${valid.name}`;

    document.querySelectorAll("#autoEqProfileGrid .profile-card").forEach((card) => {
      card.classList.toggle("active", card.dataset.eqKey === activeEq);
    });
  }

  function renderProfileGrid() {
    const grid = $("autoEqProfileGrid");
    if (!grid) return;
    grid.innerHTML = PROFILES.map((p) => `
      <button type="button" class="profile-card ${p.key === activeEq ? "active" : ""}" data-eq-key="${p.key}">
        <span class="profile-card-name">${p.name}</span>
        <span class="profile-card-sub">${p.sub}</span>
      </button>
    `).join("");

    grid.querySelectorAll(".profile-card").forEach((btn) => {
      btn.addEventListener("click", () => applyGlobalAutoEq(btn.dataset.eqKey));
    });
  }

  function drawCompass() {
    const cv = $("htCompassCanvas");
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const W = cv.width, H = cv.height;
    const cx = W / 2, cy = H / 2, R = 92;

    ctx.clearRect(0, 0, W, H);

    // Background rings
    const bg = ctx.createRadialGradient(cx, cy, 8, cx, cy, R + 16);
    bg.addColorStop(0, ht.enabled ? "rgba(56, 189, 248, 0.16)" : "rgba(255,255,255,0.04)");
    bg.addColorStop(1, "rgba(12, 15, 24, 0.95)");
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx, cy, R + 14, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1.2;
    [R, R * 0.65].forEach((r) => {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Screen indicator at top (12 o'clock)
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(cx - 32, cy - R - 10, 64, 5);
    ctx.fillStyle = "#9aa7bd";
    ctx.font = "600 10px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("EKRAN / TV", cx, cy - R - 14);

    // Head direction vector
    const effYaw = ht.enabled ? (ht.yaw * ht.sens) / 100 : 0;
    const effPitch = ht.enabled ? (ht.pitch * ht.sens) / 100 : 0;
    const rad = (effYaw * Math.PI) / 180;
    const dx = Math.sin(rad) * (R * 0.72);
    const dy = -Math.cos(rad) * (R * 0.72);

    // Direction cone
    ctx.strokeStyle = ht.enabled ? "#38bdf8" : "#64748b";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + dx, cy + dy);
    ctx.stroke();

    // Nose dot
    ctx.fillStyle = ht.enabled ? "#38bdf8" : "#64748b";
    ctx.beginPath();
    ctx.arc(cx + dx, cy + dy, 7, 0, Math.PI * 2);
    ctx.fill();

    // Head circle
    ctx.fillStyle = "#161c2c";
    ctx.strokeStyle = ht.enabled ? "#c084fc" : "rgba(255,255,255,0.22)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Center readout
    ctx.fillStyle = "#f4f7fb";
    ctx.font = "700 11px Consolas, monospace";
    ctx.fillText(`${Math.round(effYaw)}°`, cx, cy + 4);
    ctx.fillStyle = "#9aa7bd";
    ctx.font = "500 10px Consolas, monospace";
    ctx.fillText(`Pitch ${Math.round(effPitch)}°`, cx, cy + R + 16);
  }

  function pushHeadOrientation() {
    const effYaw = ht.enabled ? Math.max(-180, Math.min(180, (ht.yaw * ht.sens) / 100)) : 0;
    const effPitch = ht.enabled ? Math.max(-80, Math.min(80, (ht.pitch * ht.sens) / 100)) : 0;

    if (typeof window.setAntSonicHeadOrientation === "function") {
      window.setAntSonicHeadOrientation(effYaw, effPitch);
    }
    if (typeof window.setMusicHeadOrientation === "function") {
      window.setMusicHeadOrientation(effYaw, effPitch);
    }

    const btn = $("htToggleBtn");
    if (btn) {
      btn.textContent = ht.enabled ? "Head Tracking: WŁĄCZONY" : "Head Tracking: WYŁ";
      btn.classList.toggle("active", ht.enabled);
    }
    const gBadge = $("htGlobalBadge");
    if (gBadge) gBadge.textContent = ht.enabled ? `Head Tracking: WŁ (${Math.round(effYaw)}°)` : "Head Tracking: WYŁ";
    const pPill = $("playerHeadTrackPill");
    if (pPill) {
      pPill.style.display = ht.enabled ? "" : "none";
      pPill.textContent = `Head Tracking: ${Math.round(effYaw)}°`;
    }

    if ($("htYawVal")) $("htYawVal").textContent = `${Math.round(ht.yaw)}°`;
    if ($("htPitchVal")) $("htPitchVal").textContent = `${Math.round(ht.pitch)}°`;
    if ($("htSensVal")) $("htSensVal").textContent = `${Math.round(ht.sens)}%`;
    if ($("htYawSlider")) $("htYawSlider").value = String(Math.round(ht.yaw));
    if ($("htPitchSlider")) $("htPitchSlider").value = String(Math.round(ht.pitch));
    if ($("htSensSlider")) $("htSensSlider").value = String(Math.round(ht.sens));

    // Gray out Head Tracking sliders & center button until Head Tracking is enabled!
    const htLocked = !ht.enabled;
    const htTip = "Kliknij „Head Tracking: WYŁ”, aby aktywować śledzenie głowy";
    ["htCenterBtn", "htYawSlider", "htPitchSlider", "htSensSlider", "htSourceSelect"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.disabled = htLocked;
      el.classList.toggle("feature-locked", htLocked);
      if (htLocked) el.setAttribute("title", htTip);
    });

    drawCompass();
  }

  function handleGyro(ev) {
    if (!ht.enabled || ht.source !== "gyro") return;
    if (typeof ev.gamma === "number") {
      ht.yaw = Math.max(-90, Math.min(90, ev.gamma * 1.4));
    }
    if (typeof ev.beta === "number") {
      ht.pitch = Math.max(-45, Math.min(45, (ev.beta - 45) * 0.7));
    }
    pushHeadOrientation();
  }

  function bindHeadTrackingUi() {
    renderProfileGrid();
    applyGlobalAutoEq(activeEq);

    // Sync when user changes AutoEQ inside Music tab
    $("musicAutoEqSelect")?.addEventListener("change", (e) => {
      if (e.target.value !== activeEq) applyGlobalAutoEq(e.target.value);
    });

    const srcSel = $("htSourceSelect");
    if (srcSel) {
      srcSel.value = ht.source || "manual";
      srcSel.addEventListener("change", () => {
        ht.source = srcSel.value;
        saveHt();
        const st = $("htStatusText");
        if (ht.source === "gyro" && !gyroAttached) {
          window.addEventListener("deviceorientation", handleGyro);
          gyroAttached = true;
          if (st) st.textContent = "Aktywny czujnik żyroskopu (DeviceOrientation).";
        } else if (ht.source === "opentrack") {
          if (st) st.textContent = "Tryb kamerki opentrack (zainstaluj opentrack przyciskiem obok lub testuj suwakami).";
        } else if (st) {
          st.textContent = "Tryb ręcznej symulacji 360° — przeciągaj kompas lub suwaki.";
        }
        pushHeadOrientation();
      });
    }

    $("htToggleBtn")?.addEventListener("click", () => {
      ht.enabled = !ht.enabled;
      saveHt();
      const st = $("htStatusText");
      if (st) st.textContent = ht.enabled ? "Head Tracking aktywny — scena 3D reaguje na obrót głowy." : "Head Tracking wyłączony (scena wycentrowana).";
      pushHeadOrientation();
    });

    $("htCenterBtn")?.addEventListener("click", () => {
      ht.yaw = 0;
      ht.pitch = 0;
      saveHt();
      pushHeadOrientation();
    });

    $("htYawSlider")?.addEventListener("input", (e) => {
      ht.yaw = Number(e.target.value || 0);
      if (!ht.enabled) ht.enabled = true;
      saveHt();
      pushHeadOrientation();
    });
    $("htPitchSlider")?.addEventListener("input", (e) => {
      ht.pitch = Number(e.target.value || 0);
      if (!ht.enabled) ht.enabled = true;
      saveHt();
      pushHeadOrientation();
    });
    $("htSensSlider")?.addEventListener("input", (e) => {
      ht.sens = Number(e.target.value || 100);
      saveHt();
      pushHeadOrientation();
    });

    $("htInstallOpentrackBtn")?.addEventListener("click", async () => {
      const st = $("htStatusText");
      if (st) st.textContent = "Otwieranie strony pobierania opentrack (GitHub)...";
      try {
        const r = await fetch("/api/addons/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: "headtracking" }),
        });
        const d = await r.json();
        if (d.openUrl) window.open(d.openUrl, "_blank", "noopener");
      } catch (_) {
        window.open("https://github.com/opentrack/opentrack/releases", "_blank", "noopener");
      }
    });

    // Interactive drag on compass canvas
    const cv = $("htCompassCanvas");
    if (cv) {
      const updateFromPointer = (ev) => {
        const rect = cv.getBoundingClientRect();
        const x = (ev.clientX - rect.left) * (cv.width / rect.width) - cv.width / 2;
        const y = (ev.clientY - rect.top) * (cv.height / rect.height) - cv.height / 2;
        const angleDeg = (Math.atan2(x, -y) * 180) / Math.PI;
        ht.yaw = Math.max(-90, Math.min(90, angleDeg));
        if (!ht.enabled) ht.enabled = true;
        saveHt();
        pushHeadOrientation();
      };
      cv.addEventListener("pointerdown", (ev) => {
        compassDragging = true;
        cv.setPointerCapture(ev.pointerId);
        updateFromPointer(ev);
      });
      cv.addEventListener("pointermove", (ev) => {
        if (compassDragging) updateFromPointer(ev);
      });
      cv.addEventListener("pointerup", () => { compassDragging = false; });
      cv.addEventListener("pointercancel", () => { compassDragging = false; });
    }

    pushHeadOrientation();
  }

  window.applyGlobalAutoEq = applyGlobalAutoEq;
  window.initHeadphonesTab = () => {
    renderProfileGrid();
    pushHeadOrientation();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindHeadTrackingUi);
  } else {
    bindHeadTrackingUi();
  }
})();
