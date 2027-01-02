/* AntSonic 3D — Modular Add-on Store ("Dodatki / Moduły") + Shazam "Jaka to piosenka?" */

(function () {
  const $ = (id) => document.getElementById(id);
  let cachedAddons = [];
  let pollTimer = null;

  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
  }

  function applyAddonVisibility(addons) {
    const map = {};
    (addons || []).forEach((a) => { map[a.id] = a; });

    const isActive = (meta) => !!(meta && meta.enabled && (meta.kind === "builtin" || meta.installed));

    // Dynamically show/hide sidebar tabs ONLY when the add-on is downloaded & enabled!
    let anyAddonTabVisible = false;
    document.querySelectorAll(".v2-nav-btn[data-addon-tab]").forEach((btn) => {
      const aid = btn.dataset.addonTab;
      const show = isActive(map[aid]);
      btn.style.display = show ? "" : "none";
      if (show) anyAddonTabVisible = true;
    });
    const addonsSecLabel = $("navAddonsSectionLabel");
    if (addonsSecLabel) {
      addonsSecLabel.style.display = anyAddonTabVisible ? "" : "none";
    }

    // Dynamically show/hide contextual buttons (Shazam, AutoEQ quick button, Dubbing shortcut)
    document.querySelectorAll("[data-addon-elem]").forEach((el) => {
      const aid = el.dataset.addonElem;
      el.style.display = isActive(map[aid]) ? "" : "none";
    });

    // Toggle optional controls in Music & Player
    const karBtn = $("musicKaraokeBtn");
    if (karBtn && map.karaoke) {
      karBtn.style.display = isActive(map.karaoke) ? "" : "none";
    }
    const vizBtn = $("musicVizToggleBtn");
    if (vizBtn && map.visualizer) {
      vizBtn.style.display = isActive(map.visualizer) ? "" : "none";
    }
    const eqSel = $("musicAutoEqSelect");
    if (eqSel && map.autoeq) {
      eqSel.style.display = isActive(map.autoeq) ? "" : "none";
    }

    // Automatically reflect active EBU ADM 3D engine in Converter badge
    const cvPill = $("cvDecoderPill");
    if (cvPill && map.ebu_adm) {
      cvPill.textContent = isActive(map.ebu_adm)
        ? "oadec + EBU ADM 3D (Aktywny)"
        : "oadec 5.1.2 / FFmpeg";
    }
  }

  function renderAddonsStore(addons) {
    const grid = $("addonsStoreGrid");
    if (!grid) return;
    if (!addons || !addons.length) {
      grid.innerHTML = `<div class="hint">Brak dostępnych dodatków.</div>`;
      return;
    }

    const sorted = [...addons].sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended));
    grid.innerHTML = sorted.map((a) => {
      const recTag = a.recommended ? `<span class="pill" style="background:rgba(255,185,0,0.16); color:#ffb900; border-color:rgba(255,185,0,0.4);">★ Polecane</span>` : "";
      const pct = Math.max(0, Math.min(100, Number(a.progress || 0)));
      const badge = a.busy
        ? `<span class="pill" style="color:#60cdff;">Pobieranie ${pct}%</span>`
        : (a.installed
          ? `<span class="pill" style="color:#6ccb5f;">${a.enabled ? "Włączony" : "Wyłączony"}</span>`
          : `<span class="pill">Do pobrania</span>`);

      let actionHtml = "";
      if (a.busy) {
        actionHtml = `<button disabled style="font-size:11px;">Pobieranie ${pct}%...</button>`;
      } else if (a.kind === "builtin" || a.installed) {
        actionHtml = `<button class="${a.enabled ? "" : "primary"}" data-addon-toggle="${esc(a.id)}" data-next="${a.enabled ? "0" : "1"}" style="font-size:11px; padding:4px 10px;">${a.enabled ? "Wyłącz" : "Włącz"}</button>`;
      } else if (a.kind === "github") {
        actionHtml = `<button class="primary" data-addon-install="${esc(a.id)}" style="font-size:11px; padding:4px 10px;">Pobierz z GitHub</button>`;
      } else {
        actionHtml = `<button class="primary" data-addon-install="${esc(a.id)}" style="font-size:11px; padding:4px 10px;">Pobierz i włącz</button>`;
      }

      const progressHtml = a.busy
        ? `<div style="margin-top:8px;">
             <div style="display:flex; justify-content:space-between; font-size:11px; color:var(--text-muted); margin-bottom:4px;">
               <span>${esc(a.statusText || "Pobieranie...")}</span>
               <span style="font-family:var(--font-mono); color:#60cdff;">${pct}%</span>
             </div>
             <div style="height:6px; background:#141414; border-radius:3px; overflow:hidden; border:1px solid rgba(255,255,255,0.08);">
               <div style="height:100%; width:${Math.max(4, pct)}%; background:#60cdff; transition:width 220ms ease;"></div>
             </div>
           </div>`
        : "";

      const extraMsg = a.error
        ? `<div class="hint" style="color:#ff99a4; margin:6px 0 0;">Błąd: ${esc(a.error)}</div>`
        : (!a.busy && a.statusText ? `<div class="hint" style="color:#6ccb5f; margin:6px 0 0;">${esc(a.statusText)}</div>` : "");

      return `
        <div class="addon-card ${a.enabled ? "is-enabled" : ""}">
          <div>
            <div class="addon-head">
              <div class="addon-title">${esc(a.name)}</div>
              <div class="row" style="gap:4px;">${recTag}${badge}</div>
            </div>
            <div class="addon-desc" style="margin-top:6px;">${esc(a.desc)}</div>
            ${progressHtml}
            ${extraMsg}
          </div>
          <div class="addon-foot">
            <span>Rozmiar: ${esc(a.sizeHint)}</span>
            ${actionHtml}
          </div>
        </div>
      `;
    }).join("");

    grid.querySelectorAll("[data-addon-toggle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.addonToggle;
        const enabled = btn.dataset.next === "1";
        btn.disabled = true;
        try {
          await fetch("/api/addons/toggle", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id, enabled }),
          });
        } catch (_) {}
        refreshAddonsStore();
      });
    });

    grid.querySelectorAll("[data-addon-install]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.addonInstall;
        btn.disabled = true;
        btn.textContent = "Rozpoczynanie...";
        // Immediately show visual feedback on this card before server responds
        const card = btn.closest(".addon-card");
        if (card) {
          const item = cachedAddons.find((x) => x.id === id);
          if (item) {
            item.busy = true;
            item.progress = 5;
            item.statusText = "Rozpoczynanie pobierania...";
            item.error = "";
            renderAddonsStore(cachedAddons);
          }
        }
        try {
          const r = await fetch("/api/addons/install", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id }),
          });
          const d = await r.json();
          if (!r.ok || !d.ok) {
            const item = cachedAddons.find((x) => x.id === id);
            if (item) {
              item.busy = false;
              item.error = d.error || `Błąd HTTP ${r.status}`;
              renderAddonsStore(cachedAddons);
            }
            return;
          }
          if (d.openUrl) {
            try { window.open(d.openUrl, "_blank", "noopener"); } catch (_) {}
          }
          refreshAddonsStore();
        } catch (err) {
          const item = cachedAddons.find((x) => x.id === id);
          if (item) {
            item.busy = false;
            item.error = `Brak połączenia z serwerem: ${err.message}`;
            renderAddonsStore(cachedAddons);
          }
        }
      });
    });
  }

  async function refreshAddonsStore() {
    try {
      const r = await fetch("/api/addons");
      if (!r.ok) throw new Error("offline");
      const d = await r.json();
      cachedAddons = d.addons || [];
      applyAddonVisibility(cachedAddons);
      renderAddonsStore(cachedAddons);
      if (cachedAddons.some((a) => a.busy)) {
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = setTimeout(refreshAddonsStore, 500);
      }
    } catch (_) {
      // Offline Android APK mode: enable client-side WebAudio/Gyro built-ins automatically
      if (window.MyAtmosAndroid || location.protocol === "file:" || location.hostname === "appassets.androidplatform.net") {
        applyAddonVisibility([
          { id: "autoeq", kind: "builtin", enabled: true, installed: true },
          { id: "headtracking", kind: "builtin", enabled: true, installed: true },
          { id: "visualizer", kind: "builtin", enabled: true, installed: true },
        ]);
      }
    }
  }

  function bindShazamButton() {
    const btn = $("playerShazamBtn");
    const out = $("playerShazamResult");
    if (!btn) return;
    btn.addEventListener("click", async () => {
      const fn = window._antsonicCurrentMovie || "";
      const vid = $("videoEl");
      const ts = vid ? Number(vid.currentTime || 0) : 0;
      if (!fn) {
        if (out) {
          out.style.display = "block";
          out.textContent = "Aby rozpoznać utwór (ShazamIO), uruchom film z biblioteki lub utwór w odtwarzaczu.";
        }
        return;
      }
      if (out) {
        out.style.display = "block";
        out.textContent = "Rozpoznawanie piosenki w tej scenie...";
      }
      try {
        const r = await fetch("/api/addons/shazam", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: fn, timestampSec: ts }),
        });
        const d = await r.json();
        if (!d.ok) {
          if (out) out.textContent = d.error || "Błąd rozpoznawania.";
          return;
        }
        if (!d.found) {
          if (out) out.textContent = d.message || "Nie rozpoznano utworu.";
          return;
        }
        if (out) {
          out.innerHTML = `Rozpoznano: <strong>${esc(d.artist)} — ${esc(d.title)}</strong>` +
            (d.shazamUrl ? ` • <a href="${esc(d.shazamUrl)}" target="_blank" rel="noopener" style="color:#60cdff;">Shazam</a>` : "");
        }
      } catch (err) {
        if (out) out.textContent = `Błąd: ${err.message}`;
      }
    });
  }

  function initAddons() {
    bindShazamButton();
    refreshAddonsStore();
  }

  window.refreshAddonsStore = refreshAddonsStore;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAddons);
  } else {
    initAddons();
  }
})();
