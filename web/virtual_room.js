/* AntSonic 3D — Interactive Virtual Room (Top View + Side/Height View with Wall Meters & Draggable Labeled Speakers) */

(function () {
  const STORAGE_KEY = "antsonic_virtual_room_v1";
  const SPEED_OF_SOUND = 343.0; // m/s
  const WORLD_M = 8.0;          // 8m x 8m top-down workspace
  const MAX_H_M = 4.2;          // 4.2m max ceiling height

  const SPK_META = [
    { key: "FL",   short: "FL",   label: "Przód L",    color: "#60cdff" },
    { key: "FR",   short: "FR",   label: "Przód P",    color: "#38a3f1" },
    { key: "C",    short: "C",    label: "Centralny",  color: "#6ccb5f" },
    { key: "LFE",  short: "LFE",  label: "Sub",        color: "#ffb900" },
    { key: "SL",   short: "SL",   label: "Tył L",      color: "#f78166" },
    { key: "SR",   short: "SR",   label: "Tył P",      color: "#ff99a4" },
    { key: "TopL", short: "TopL", label: "Sufit L",    color: "#d99ef0" },
    { key: "TopR", short: "TopR", label: "Sufit P",    color: "#c586c0" },
  ];

  function defaultState() {
    return {
      enabled: false,          // Domyślnie WYŁĄCZONE (0.0 ms, bez ingerencji w dźwięk)
      targetMode: "amp_only",  // "amp_only" | "all"
      zeroDelay: true,         // true = zawsze 0.0 ms (opóźnienia robi tylko wzmacniacz!)
      // 4 draggable room corners in meters (Top View: x in [-4..4], z in [-4..4], z<0 is Front/TV)
      corners: [
        { x: -2.2, z: -2.0 }, // Front-Left
        { x:  2.2, z: -2.0 }, // Front-Right
        { x:  2.2, z:  2.0 }, // Back-Right
        { x: -2.2, z:  2.0 }, // Back-Left
      ],
      ceilingH: 2.6, // meters
      listener: { x: 0.0, y: 1.05, z: 0.45 },
      speakers: {
        FL:   { x: -1.65, y: 1.05, z: -1.65 },
        FR:   { x:  1.65, y: 1.05, z: -1.65 },
        C:    { x:  0.00, y: 0.95, z: -1.75 },
        LFE:  { x: -0.95, y: 0.25, z: -1.65 },
        SL:   { x: -1.80, y: 1.15, z:  1.15 },
        SR:   { x:  1.80, y: 1.15, z:  1.15 },
        TopL: { x: -1.15, y: 2.45, z: -0.35 },
        TopR: { x:  1.15, y: 2.45, z: -0.35 },
      },
    };
  }

  let room = defaultState();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && Array.isArray(saved.corners) && saved.corners.length === 4 && saved.speakers) {
      room = { ...defaultState(), ...saved };
    }
  } catch (_) {}

  let bound = false;
  let dragTarget = null; // { view: "top"|"side", type: "corner"|"speaker"|"listener"|"ceiling", id }
  let hoverTarget = null;
  let selectedSpk = "FL";

  const $ = (id) => document.getElementById(id);

  function saveRoom() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(room)); } catch (_) {}
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // ---- Coordinate transforms ----
  function topToPx(cv, x, z) {
    const pad = 34;
    const w = cv.width - pad * 2;
    const h = cv.height - pad * 2;
    return {
      px: pad + ((x + WORLD_M / 2) / WORLD_M) * w,
      py: pad + ((z + WORLD_M / 2) / WORLD_M) * h,
    };
  }

  function pxToTop(cv, px, py) {
    const pad = 34;
    const w = cv.width - pad * 2;
    const h = cv.height - pad * 2;
    return {
      x: clamp(((px - pad) / w) * WORLD_M - WORLD_M / 2, -WORLD_M / 2 + 0.1, WORLD_M / 2 - 0.1),
      z: clamp(((py - pad) / h) * WORLD_M - WORLD_M / 2, -WORLD_M / 2 + 0.1, WORLD_M / 2 - 0.1),
    };
  }

  function sideToPx(cv, z, y) {
    const padL = 42, padR = 24, padT = 26, padB = 34;
    const w = cv.width - padL - padR;
    const h = cv.height - padT - padB;
    return {
      px: padL + ((z + WORLD_M / 2) / WORLD_M) * w,
      py: padT + (1 - y / MAX_H_M) * h,
    };
  }

  function pxToSide(cv, px, py) {
    const padL = 42, padR = 24, padT = 26, padB = 34;
    const w = cv.width - padL - padR;
    const h = cv.height - padT - padB;
    return {
      z: clamp(((px - padL) / w) * WORLD_M - WORLD_M / 2, -WORLD_M / 2 + 0.1, WORLD_M / 2 - 0.1),
      y: clamp((1 - (py - padT) / h) * MAX_H_M, 0.05, MAX_H_M - 0.1),
    };
  }

  function getRoomZBounds() {
    const zs = room.corners.map((c) => c.z);
    return { zMin: Math.min(...zs), zMax: Math.max(...zs) };
  }

  // ---- Acoustic Distance / Delay / Gain Math ----
  function computeAcoustics() {
    const L = room.listener;
    const rows = SPK_META.map((m) => {
      const s = room.speakers[m.key];
      const dx = s.x - L.x;
      const dy = s.y - L.y;
      const dz = s.z - L.z;
      const dist = Math.max(0.25, Math.sqrt(dx * dx + dy * dy + dz * dz));
      return { ...m, dist, x: s.x, y: s.y, z: s.z };
    });
    const maxDist = Math.max(...rows.map((r) => r.dist));
    const frontRef = (rows[0].dist + rows[1].dist) / 2;
    rows.forEach((r) => {
      r.delayMs = room.zeroDelay ? 0.0 : ((maxDist - r.dist) / SPEED_OF_SOUND) * 1000.0;
      r.gainDb = room.zeroDelay ? 0.0 : clamp(20 * Math.log10(r.dist / Math.max(0.3, frontRef)), -6.0, 6.0);
    });
    return rows;
  }

  function applyToAudioEngine(pushCinema = false) {
    const st = $("vrStatusText");
    if (!room.enabled) {
      if (pushCinema) {
        fetch("/api/cinema/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ heightDelayMs: 0.0, heightGainDb: 0.0 }),
        }).catch(() => {});
        if (st) st.textContent = "Wirtualizacja pokoju 3D jest WYŁĄCZONA (opóźnienie: 0.0 ms — steruje wyłącznie wzmacniacz).";
      }
      return;
    }

    if (room.targetMode !== "amp_only" && typeof window.applyVirtualRoomPositions === "function") {
      window.applyVirtualRoomPositions(room.speakers, room.listener);
    }
    const rows = computeAcoustics();
    const topL = rows.find((r) => r.key === "TopL");
    const topR = rows.find((r) => r.key === "TopR");
    const avgTopDelay = room.zeroDelay ? 0.0 : (topL && topR ? Math.round(((topL.delayMs + topR.delayMs) / 2) * 10) / 10 : 0.0);
    const avgTopGain = room.zeroDelay ? 0.0 : (topL && topR ? Math.round(((topL.gainDb + topR.gainDb) / 2) * 10) / 10 : 0.0);

    if (pushCinema) {
      fetch("/api/cinema/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          heightDelayMs: Math.max(0, avgTopDelay),
          heightGainDb: avgTopGain,
        }),
      }).catch(() => {});
      if (st) {
        const modeTxt = room.targetMode === "amp_only" ? "Tylko wzmacniacz 5.1.2" : "Wzmacniacz + Słuchawki 3D";
        st.textContent = `Wirtualizacja WŁ (${modeTxt}) • Opóźnienie góry: ${avgTopDelay.toFixed(1)} ms • Korekta: ${avgTopGain >= 0 ? "+" : ""}${avgTopGain.toFixed(1)} dB.`;
      }
    }
  }

  function renderAcousticsSummary() {
    const box = $("vrAcousticsGrid");
    if (!box) return;
    const rows = computeAcoustics();
    box.innerHTML = rows.map((r) => `
      <div class="cv-metric-card" style="padding:7px 9px;">
        <div class="cv-ch-name" style="margin-bottom:3px;">
          <span>${r.short} (${r.label})</span>
          <span class="cv-legend-dot" style="background:${r.color};"></span>
        </div>
        <div style="font-family:var(--font-mono); font-size:11.5px; color:#e6eef8;">
          ${r.dist.toFixed(2)} m • +${r.delayMs.toFixed(1)} ms
        </div>
        <div class="cv-ch-sub">Wys: ${r.y.toFixed(2)} m • ${r.gainDb >= 0 ? "+" : ""}${r.gainDb.toFixed(1)} dB</div>
      </div>
    `).join("");
  }

  // ---- Drawing: TOP VIEW (X / Z) ----
  function getRoomDims() {
    const xs = room.corners.map((c) => c.x);
    const zs = room.corners.map((c) => c.z);
    return {
      w: Math.max(1.5, Math.max(...xs) - Math.min(...xs)),
      d: Math.max(1.5, Math.max(...zs) - Math.min(...zs)),
      h: room.ceilingH,
    };
  }

  function setRoomRectDims(w, d, h) {
    const hw = clamp(Number(w) || 4.4, 1.8, 7.6) / 2;
    const hd = clamp(Number(d) || 4.0, 1.8, 7.6) / 2;
    room.corners = [
      { x: -hw, z: -hd },
      { x:  hw, z: -hd },
      { x:  hw, z:  hd },
      { x: -hw, z:  hd },
    ];
    room.ceilingH = clamp(Number(h) || 2.6, 1.8, 4.0);
  }

  function syncSelectedInspector() {
    const s = room.speakers[selectedSpk];
    const meta = SPK_META.find((m) => m.key === selectedSpk);
    if (!s || !meta) return;
    const lbl = $("vrSelSpkLabel");
    if (lbl) lbl.textContent = `${meta.short} (${meta.label})`;
    const ix = $("vrSpkX"), iz = $("vrSpkZ"), iy = $("vrSpkY");
    if (ix) ix.value = s.x.toFixed(2);
    if (iz) iz.value = s.z.toFixed(2);
    if (iy) iy.value = s.y.toFixed(2);

    const dims = getRoomDims();
    const rw = $("vrDimW"), rd = $("vrDimD"), rh = $("vrDimH");
    if (rw && document.activeElement !== rw) rw.value = dims.w.toFixed(2);
    if (rd && document.activeElement !== rd) rd.value = dims.d.toFixed(2);
    if (rh && document.activeElement !== rh) rh.value = dims.h.toFixed(2);
  }

  function drawRoundedPill(ctx, x, y, w, h, r, fill, stroke) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
  }

  function drawTopView() {
    const cv = $("vrTopCanvas");
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const W = cv.width, H = cv.height;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#191919";
    ctx.fillRect(0, 0, W, H);

    // Crisp 0.5m metric CAD grid (Fluent 2 spec)
    for (let m = -4; m <= 4; m += 0.5) {
      const major = Math.abs(m % 1) < 0.01;
      ctx.strokeStyle = major ? "rgba(255,255,255,0.065)" : "rgba(255,255,255,0.025)";
      ctx.lineWidth = 1;
      const p1 = topToPx(cv, m, -4), p2 = topToPx(cv, m, 4);
      ctx.beginPath(); ctx.moveTo(p1.px, p1.py); ctx.lineTo(p2.px, p2.py); ctx.stroke();
      const q1 = topToPx(cv, -4, m), q2 = topToPx(cv, 4, m);
      ctx.beginPath(); ctx.moveTo(q1.px, q1.py); ctx.lineTo(q2.px, q2.py); ctx.stroke();
    }

    // Room floor & architectural thick walls
    const pts = room.corners.map((c) => topToPx(cv, c.x, c.z));
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py)));
    ctx.closePath();
    ctx.fillStyle = "#22252b";
    ctx.fill();
    ctx.strokeStyle = "#3f3f46";
    ctx.lineWidth = 6;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.strokeStyle = "#60cdff";
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.lineJoin = "miter";

    // TV / Screen bar on the front wall (between corner 0 and 1)
    const tvLx = pts[0].px + (pts[1].px - pts[0].px) * 0.28;
    const tvLy = pts[0].py + (pts[1].py - pts[0].py) * 0.28;
    const tvRx = pts[0].px + (pts[1].px - pts[0].px) * 0.72;
    const tvRy = pts[0].py + (pts[1].py - pts[0].py) * 0.72;
    ctx.strokeStyle = "#60cdff";
    ctx.lineWidth = 4.5;
    ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(tvLx, tvLy); ctx.lineTo(tvRx, tvRy); ctx.stroke();
    ctx.lineCap = "butt";

    // External CAD dimension lines + clean meter badges outside each wall
    ctx.font = "600 10.5px 'Cascadia Code', Consolas, monospace";
    for (let i = 0; i < 4; i++) {
      const a = room.corners[i], b = room.corners[(i + 1) % 4];
      const lenM = Math.hypot(b.x - a.x, b.z - a.z);
      const pa = pts[i], pb = pts[(i + 1) % 4];
      const dx = pb.px - pa.px, dy = pb.py - pa.py;
      const segLen = Math.hypot(dx, dy) || 1;
      // Outward unit normal
      const nx = dy / segLen, ny = -dx / segLen;
      const dOff = 18;
      const ax = pa.px + nx * dOff, ay = pa.py + ny * dOff;
      const bx = pb.px + nx * dOff, by = pb.py + ny * dOff;

      // Dimension witness ticks + line
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pa.px + nx * 6, pa.py + ny * 6); ctx.lineTo(ax + nx * 3, ay + ny * 3);
      ctx.moveTo(pb.px + nx * 6, pb.py + ny * 6); ctx.lineTo(bx + nx * 3, by + ny * 3);
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      ctx.stroke();

      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      const tag = i === 0 ? `TV • ${lenM.toFixed(2)} m` : `${lenM.toFixed(2)} m`;
      const tw = ctx.measureText(tag).width + 12;
      drawRoundedPill(ctx, mx - tw / 2, my - 9, tw, 18, 4, "#1c1c1c", i === 0 ? "rgba(96,205,255,0.45)" : "#3f3f46");
      ctx.fillStyle = i === 0 ? "#60cdff" : "#d4d4d8";
      ctx.textAlign = "center";
      ctx.fillText(tag, mx, my + 3.5);
    }

    // Draggable room corner handles (clean architectural squares)
    pts.forEach((p, idx) => {
      const active = (dragTarget && dragTarget.type === "corner" && dragTarget.id === idx) ||
                     (hoverTarget && hoverTarget.type === "corner" && hoverTarget.id === idx);
      const sz = active ? 10 : 7;
      ctx.fillStyle = active ? "#ffb900" : "#f3f3f3";
      ctx.strokeStyle = "#191919";
      ctx.lineWidth = 1.8;
      ctx.fillRect(p.px - sz / 2, p.py - sz / 2, sz, sz);
      ctx.strokeRect(p.px - sz / 2, p.py - sz / 2, sz, sz);
    });

    // Listener sofa/seat + subtle acoustic rings (1m, 2m)
    const lp = topToPx(cv, room.listener.x, room.listener.z);
    [1.0, 2.0].forEach((radM) => {
      const edge = topToPx(cv, room.listener.x + radM, room.listener.z);
      ctx.strokeStyle = "rgba(108, 203, 95, 0.14)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.arc(lp.px, lp.py, Math.abs(edge.px - lp.px), 0, Math.PI * 2); ctx.stroke();
    });
    ctx.setLineDash([]);

    // Active distance ray ONLY to selected speaker (clean, uncluttered)
    const selSpkObj = room.speakers[selectedSpk];
    const selMeta = SPK_META.find((m) => m.key === selectedSpk);
    if (selSpkObj && selMeta) {
      const sp = topToPx(cv, selSpkObj.x, selSpkObj.z);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = selMeta.color;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(lp.px, lp.py); ctx.lineTo(sp.px, sp.py); ctx.stroke();
      ctx.setLineDash([]);

      const d3d = Math.hypot(selSpkObj.x - room.listener.x, selSpkObj.y - room.listener.y, selSpkObj.z - room.listener.z);
      const dmx = (lp.px + sp.px) / 2, dmy = (lp.py + sp.py) / 2;
      const dTag = `${d3d.toFixed(2)} m`;
      ctx.font = "600 10px 'Cascadia Code', Consolas, monospace";
      const dtw = ctx.measureText(dTag).width + 10;
      drawRoundedPill(ctx, dmx - dtw / 2, dmy - 8, dtw, 16, 4, "#191919", selMeta.color);
      ctx.fillStyle = "#f3f3f3";
      ctx.textAlign = "center";
      ctx.fillText(dTag, dmx, dmy + 3);
    }

    // Listener armchair silhouette + forward indicator
    drawRoundedPill(ctx, lp.px - 18, lp.py - 8, 36, 20, 6, "rgba(108, 203, 95, 0.16)", "rgba(108, 203, 95, 0.65)");
    ctx.fillStyle = "#6ccb5f";
    ctx.strokeStyle = "#191919";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(lp.px, lp.py, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(lp.px, lp.py - 16);
    ctx.lineTo(lp.px - 4.5, lp.py - 10);
    ctx.lineTo(lp.px + 4.5, lp.py - 10);
    ctx.closePath();
    ctx.fillStyle = "#6ccb5f";
    ctx.fill();
    ctx.fillStyle = "#07131a";
    ctx.font = "700 9px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("TY", lp.px, lp.py + 3.2);

    // Draw crisp speaker badges with short code inside (no overlapping long text!)
    SPK_META.forEach((m) => {
      const s = room.speakers[m.key];
      const p = topToPx(cv, s.x, s.z);
      const isSel = selectedSpk === m.key;
      const isDrag = dragTarget && dragTarget.type === "speaker" && dragTarget.id === m.key;
      const isHov = hoverTarget && hoverTarget.type === "speaker" && hoverTarget.id === m.key;
      const r = isDrag ? 13 : (isSel || isHov ? 12 : 10.5);

      if (isSel) {
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.px, p.py, r + 4, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.fillStyle = m.color;
      ctx.strokeStyle = isSel || isDrag ? "#ffffff" : "#191919";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.px, p.py, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      const code = m.short.replace("Top", "T");
      ctx.font = "700 9px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#07131a";
      ctx.fillText(code, p.px, p.py + 3.2);

      // Show full label pill ONLY for selected/hovered speaker so map stays crystal clean
      if (isSel || isDrag || isHov) {
        const lbl = `${m.short} • ${m.label}`;
        ctx.font = "600 10px 'Segoe UI', sans-serif";
        const tw = ctx.measureText(lbl).width + 10;
        drawRoundedPill(ctx, p.px - tw / 2, p.py - r - 21, tw, 17, 4, "#191919", m.color);
        ctx.fillStyle = "#f3f3f3";
        ctx.fillText(lbl, p.px, p.py - r - 9);
      }
    });
  }

  // ---- Drawing: SIDE VIEW (Z / Y Height — Architectural Cross-Section) ----
  function drawSideView() {
    const cv = $("vrSideCanvas");
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const W = cv.width, H = cv.height;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#191919";
    ctx.fillRect(0, 0, W, H);

    // Horizontal height reference grid every 0.5m
    ctx.font = "10px 'Cascadia Code', Consolas, monospace";
    ctx.textAlign = "right";
    for (let y = 0; y <= 4.0; y += 0.5) {
      const major = Math.abs(y % 1) < 0.01;
      ctx.strokeStyle = major ? "rgba(255,255,255,0.065)" : "rgba(255,255,255,0.025)";
      ctx.lineWidth = 1;
      const p1 = sideToPx(cv, -4, y);
      const p2 = sideToPx(cv, 4, y);
      ctx.beginPath(); ctx.moveTo(p1.px, p1.py); ctx.lineTo(p2.px, p2.py); ctx.stroke();
      if (major) {
        ctx.fillStyle = "#767676";
        ctx.fillText(`${y.toFixed(0)}m`, 36, p1.py + 3.5);
      }
    }

    // Room cross-section box (Floor 0m -> Ceiling room.ceilingH, zMin -> zMax)
    const { zMin, zMax } = getRoomZBounds();
    const fl = sideToPx(cv, zMin, 0);
    const fr = sideToPx(cv, zMax, 0);
    const cl = sideToPx(cv, zMin, room.ceilingH);
    const cr = sideToPx(cv, zMax, room.ceilingH);
    const roomPxW = cr.px - cl.px;
    const roomPxH = fl.py - cl.py;

    // Room interior fill
    ctx.fillStyle = "#22252b";
    ctx.fillRect(cl.px, cl.py, roomPxW, roomPxH);

    // Floor slab hatching under 0m
    ctx.fillStyle = "#2b2b2b";
    ctx.fillRect(cl.px - 6, fl.py, roomPxW + 12, 8);
    ctx.strokeStyle = "#3f3f46";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cl.px - 6, fl.py); ctx.lineTo(cr.px + 6, fl.py); ctx.stroke();

    // Side walls & ceiling architectural border
    ctx.strokeStyle = "#3f3f46";
    ctx.lineWidth = 5;
    ctx.strokeRect(cl.px, cl.py, roomPxW, roomPxH);
    ctx.strokeStyle = "#60cdff";
    ctx.lineWidth = 1.6;
    ctx.strokeRect(cl.px, cl.py, roomPxW, roomPxH);

    // TV mounted on front wall (left side of cross-section)
    const tvBot = sideToPx(cv, zMin, 0.75).py;
    const tvTop = sideToPx(cv, zMin, 1.55).py;
    ctx.strokeStyle = "#60cdff";
    ctx.lineWidth = 4.5;
    ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(cl.px + 4, tvBot); ctx.lineTo(cl.px + 4, tvTop); ctx.stroke();
    ctx.lineCap = "butt";

    // Ear-level reference dashed line across the room
    const earY = sideToPx(cv, zMin, room.listener.y).py;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(108, 203, 95, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cl.px + 4, earY); ctx.lineTo(cr.px - 4, earY); ctx.stroke();
    ctx.setLineDash([]);

    // Right-side CAD height dimension arrow
    const dimX = cr.px + 14;
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cr.px + 4, cl.py); ctx.lineTo(dimX + 4, cl.py);
    ctx.moveTo(cr.px + 4, fl.py); ctx.lineTo(dimX + 4, fl.py);
    ctx.moveTo(dimX, cl.py); ctx.lineTo(dimX, fl.py);
    ctx.stroke();

    // Draggable Ceiling Height Handle + pill
    const cmx = (cl.px + cr.px) / 2;
    const ceilActive = (dragTarget && dragTarget.type === "ceiling") || (hoverTarget && hoverTarget.type === "ceiling");
    drawRoundedPill(ctx, cmx - 76, cl.py - 22, 152, 18, 4, "#1c1c1c", ceilActive ? "#ffb900" : "rgba(96,205,255,0.45)");
    ctx.font = "600 10.5px 'Cascadia Code', Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillStyle = ceilActive ? "#ffb900" : "#60cdff";
    ctx.fillText(`SUFIT • ${room.ceilingH.toFixed(2)} m ↑↓`, cmx, cl.py - 9.5);

    ctx.fillStyle = ceilActive ? "#ffb900" : "#f3f3f3";
    ctx.strokeStyle = "#191919";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cmx, cl.py, ceilActive ? 7 : 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // Front / Rear floor labels
    ctx.font = "600 10px 'Segoe UI', sans-serif";
    ctx.fillStyle = "#a6a6a6";
    ctx.textAlign = "left";
    ctx.fillText("PRZÓD (TV)", cl.px, fl.py + 22);
    ctx.textAlign = "right";
    ctx.fillText("TYŁ", cr.px, fl.py + 22);

    // Listener silhouette in side view
    const lp = sideToPx(cv, room.listener.z, room.listener.y);
    ctx.strokeStyle = "rgba(108, 203, 95, 0.5)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(lp.px, lp.py + 10);
    ctx.lineTo(lp.px, fl.py);
    ctx.stroke();
    ctx.fillStyle = "#6ccb5f";
    ctx.strokeStyle = "#191919";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(lp.px, lp.py, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#07131a";
    ctx.font = "700 9px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("TY", lp.px, lp.py + 3.2);
    ctx.font = "10px 'Cascadia Code', Consolas, monospace";
    ctx.fillStyle = "#6ccb5f";
    ctx.fillText(`Uszy ${room.listener.y.toFixed(2)}m`, lp.px, fl.py + 22);

    // Speaker height dots with slight L/R horizontal offset so pairs NEVER overlap!
    const lrOffset = { FL: -8, FR: 8, SL: -8, SR: 8, TopL: -8, TopR: 8, C: 0 };
    SPK_META.forEach((m) => {
      const s = room.speakers[m.key];
      const baseP = sideToPx(cv, s.z, s.y);
      const px = baseP.px + (lrOffset[m.key] || 0);
      const py = baseP.py;
      const isSel = selectedSpk === m.key;
      const isDrag = dragTarget && dragTarget.type === "speaker" && dragTarget.id === m.key;
      const isHov = hoverTarget && hoverTarget.type === "speaker" && hoverTarget.id === m.key;
      const r = isDrag ? 12 : (isSel || isHov ? 11 : 9.5);

      // Vertical drop/mount line to ceiling (for Top) or floor (for bed)
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = isSel ? m.color : "rgba(255,255,255,0.14)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px, m.isTop ? cl.py : fl.py);
      ctx.stroke();
      ctx.setLineDash([]);

      if (isSel) {
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px, py, r + 3.5, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.fillStyle = m.color;
      ctx.strokeStyle = isSel || isDrag ? "#ffffff" : "#191919";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      const code = m.short.replace("Top", "T");
      ctx.font = "700 8.5px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#07131a";
      ctx.fillText(code, px, py + 3);

      // Show clean height pill ONLY for selected/hovered speaker
      if (isSel || isDrag || isHov) {
        const tag = `${m.short} • ${s.y.toFixed(2)} m`;
        ctx.font = "600 10px 'Cascadia Code', Consolas, monospace";
        const tw = ctx.measureText(tag).width + 10;
        const ty = m.isTop ? py + r + 5 : py - r - 21;
        drawRoundedPill(ctx, px - tw / 2, ty, tw, 17, 4, "#191919", m.color);
        ctx.fillStyle = "#f3f3f3";
        ctx.fillText(tag, px, ty + 11.5);
      }
    });
  }

  function redrawAll() {
    drawTopView();
    drawSideView();
    renderAcousticsSummary();
    syncSelectedInspector();
  }

  // ---- Hit testing & pointer drag ----
  function getCanvasPos(cv, ev) {
    const rect = cv.getBoundingClientRect();
    return {
      px: ((ev.clientX - rect.left) / rect.width) * cv.width,
      py: ((ev.clientY - rect.top) / rect.height) * cv.height,
    };
  }

  function hitTestTop(cv, px, py) {
    for (const m of SPK_META) {
      const p = topToPx(cv, room.speakers[m.key].x, room.speakers[m.key].z);
      if (Math.hypot(px - p.px, py - p.py) <= 14) return { view: "top", type: "speaker", id: m.key };
    }
    const lp = topToPx(cv, room.listener.x, room.listener.z);
    if (Math.hypot(px - lp.px, py - lp.py) <= 14) return { view: "top", type: "listener", id: "L" };
    for (let i = 0; i < 4; i++) {
      const p = topToPx(cv, room.corners[i].x, room.corners[i].z);
      if (Math.hypot(px - p.px, py - p.py) <= 13) return { view: "top", type: "corner", id: i };
    }
    return null;
  }

  function hitTestSide(cv, px, py) {
    const lrOffset = { FL: -8, FR: 8, SL: -8, SR: 8, TopL: -8, TopR: 8, C: 0 };
    for (const m of SPK_META) {
      const p = sideToPx(cv, room.speakers[m.key].z, room.speakers[m.key].y);
      if (Math.hypot(px - (p.px + (lrOffset[m.key] || 0)), py - p.py) <= 14) {
        return { view: "side", type: "speaker", id: m.key };
      }
    }
    const lp = sideToPx(cv, room.listener.z, room.listener.y);
    if (Math.hypot(px - lp.px, py - lp.py) <= 14) return { view: "side", type: "listener", id: "L" };
    const { zMin, zMax } = getRoomZBounds();
    const cl = sideToPx(cv, zMin, room.ceilingH);
    const cr = sideToPx(cv, zMax, room.ceilingH);
    if (px >= cl.px - 12 && px <= cr.px + 12 && Math.abs(py - cl.py) <= 12) {
      return { view: "side", type: "ceiling", id: "ceil" };
    }
    return null;
  }

  function bindCanvas(cv, view) {
    if (!cv) return;
    cv.addEventListener("pointerdown", (ev) => {
      const { px, py } = getCanvasPos(cv, ev);
      const hit = view === "top" ? hitTestTop(cv, px, py) : hitTestSide(cv, px, py);
      if (hit) {
        if (hit.type === "speaker") selectedSpk = hit.id;
        dragTarget = hit;
        cv.setPointerCapture(ev.pointerId);
        redrawAll();
      }
    });

    cv.addEventListener("pointermove", (ev) => {
      const { px, py } = getCanvasPos(cv, ev);
      if (!dragTarget) {
        const hit = view === "top" ? hitTestTop(cv, px, py) : hitTestSide(cv, px, py);
        hoverTarget = hit;
        cv.style.cursor = hit ? "grab" : "default";
        redrawAll();
        return;
      }
      if (dragTarget.view !== view) return;
      cv.style.cursor = "grabbing";
      if (view === "top") {
        const w = pxToTop(cv, px, py);
        if (dragTarget.type === "speaker") {
          room.speakers[dragTarget.id].x = Math.round(w.x * 20) / 20;
          room.speakers[dragTarget.id].z = Math.round(w.z * 20) / 20;
        } else if (dragTarget.type === "listener") {
          room.listener.x = Math.round(w.x * 20) / 20;
          room.listener.z = Math.round(w.z * 20) / 20;
        } else if (dragTarget.type === "corner") {
          room.corners[dragTarget.id].x = Math.round(w.x * 20) / 20;
          room.corners[dragTarget.id].z = Math.round(w.z * 20) / 20;
        }
      } else {
        const w = pxToSide(cv, px, py);
        if (dragTarget.type === "speaker") {
          room.speakers[dragTarget.id].z = Math.round(w.z * 20) / 20;
          room.speakers[dragTarget.id].y = Math.round(clamp(w.y, 0.05, room.ceilingH) * 20) / 20;
        } else if (dragTarget.type === "listener") {
          room.listener.z = Math.round(w.z * 20) / 20;
          room.listener.y = Math.round(clamp(w.y, 0.3, room.ceilingH - 0.2) * 20) / 20;
        } else if (dragTarget.type === "ceiling") {
          room.ceilingH = Math.round(clamp(w.y, 1.8, 4.0) * 20) / 20;
        }
      }
      applyToAudioEngine(false);
      redrawAll();
    });

    const endDrag = () => {
      if (dragTarget) {
        dragTarget = null;
        saveRoom();
        applyToAudioEngine(false);
        redrawAll();
      }
    };
    cv.addEventListener("pointerup", endDrag);
    cv.addEventListener("pointercancel", endDrag);
  }

  function syncControlsUi() {
    const enCb = $("vrEnableCb");
    const zeroCb = $("vrZeroDelayCb");
    const modeSel = $("vrTargetModeSelect");
    if (enCb) enCb.checked = !!room.enabled;
    if (zeroCb) zeroCb.checked = !!room.zeroDelay;
    if (modeSel) modeSel.value = room.targetMode || "amp_only";

    // Gray out Virtual Room dimension/speaker controls until "Włącz wirtualizację" is checked!
    const locked = !room.enabled;
    const tip = "Zaznacz „Włącz wirtualizację”, aby aktywować ustawienia pokoju 3D";
    ["vrZeroDelayCb", "vrTargetModeSelect", "vrDimW", "vrDimD", "vrDimH", "vrSpkX", "vrSpkZ", "vrSpkY"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.disabled = locked;
      el.classList.toggle("feature-locked", locked);
      if (locked) el.setAttribute("title", tip);
    });
    const bar = document.querySelector(".vr-inputs-bar");
    if (bar) bar.classList.toggle("feature-locked", locked);
  }

  function initVirtualRoom() {
    if (!bound) {
      bound = true;
      bindCanvas($("vrTopCanvas"), "top");
      bindCanvas($("vrSideCanvas"), "side");
      $("vrEnableCb")?.addEventListener("change", (e) => {
        room.enabled = !!e.target.checked;
        syncControlsUi();
        saveRoom();
        applyToAudioEngine(true);
        redrawAll();
      });
      $("vrZeroDelayCb")?.addEventListener("change", (e) => {
        room.zeroDelay = !!e.target.checked;
        saveRoom();
        applyToAudioEngine(true);
        redrawAll();
      });
      $("vrTargetModeSelect")?.addEventListener("change", (e) => {
        room.targetMode = e.target.value || "amp_only";
        saveRoom();
        applyToAudioEngine(true);
      });
      $("vrApplyBtn")?.addEventListener("click", () => {
        room.enabled = true;
        syncControlsUi();
        saveRoom();
        applyToAudioEngine(true);
      });
      $("vrResetBtn")?.addEventListener("click", () => {
        room = defaultState();
        syncControlsUi();
        saveRoom();
        applyToAudioEngine(true);
        redrawAll();
      });

      // Exact meter inputs for Room Dimensions (W x D x H)
      const applyDimInputs = () => {
        setRoomRectDims($("vrDimW")?.value, $("vrDimD")?.value, $("vrDimH")?.value);
        saveRoom();
        applyToAudioEngine(false);
        redrawAll();
      };
      ["vrDimW", "vrDimD", "vrDimH"].forEach((id) => {
        $(id)?.addEventListener("change", applyDimInputs);
      });

      // Exact meter inputs for selected speaker (X, Z, Height Y)
      const applySpkInputs = () => {
        const s = room.speakers[selectedSpk];
        if (!s) return;
        s.x = clamp(Number($("vrSpkX")?.value) || 0, -3.9, 3.9);
        s.z = clamp(Number($("vrSpkZ")?.value) || 0, -3.9, 3.9);
        s.y = clamp(Number($("vrSpkY")?.value) || 1, 0.05, room.ceilingH);
        saveRoom();
        applyToAudioEngine(false);
        redrawAll();
      };
      ["vrSpkX", "vrSpkZ", "vrSpkY"].forEach((id) => {
        $(id)?.addEventListener("change", applySpkInputs);
      });
    }
    syncControlsUi();
    redrawAll();
    applyToAudioEngine(false);
  }

  window.initVirtualRoom = initVirtualRoom;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => setTimeout(initVirtualRoom, 120));
  } else {
    setTimeout(initVirtualRoom, 120);
  }
})();
