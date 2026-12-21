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
      const badge = a.busy
        ? `<span class="pill">Pobieranie...</span>`
        : (a.installed
          ? `<span class="pill" style="color:#6ccb5f;">${a.enabled ? "Włączony" : "Wyłączony"}</span>`
          : `<span class="pill">Do pobrania</span>`);

      let actionHtml = "";
      if (a.busy) {
        actionHtml = `<button disabled style="font-size:11px;">Instalowanie...</button>`;
      } else if (a.kind === "builtin" || a.installed) {
        actionHtml = `<button class="${a.enabled ? "" : "primary"}" data-addon-toggle="${esc(a.id)}" data-next="${a.enabled ? "0" : "1"}" style="font-size:11px; padding:4px 10px;">${a.enabled ? "Wyłącz" : "Włącz"}</button>`;
      } else if (a.kind === "github") {
        actionHtml = `<button class="primary" data-addon-install="${esc(a.id)}" style="font-size:11px; padding:4px 10px;">Pobierz z GitHub</button>`;
      } else {
        actionHtml = `<button class="primary" data-addon-install="${esc(a.id)}" style="font-size:11px; padding:4px 10px;">Pobierz i włącz</button>`;
      }

      const extraMsg = a.error
        ? `<div class="hint" style="color:#ff8080; margin:0;">${esc(a.error)}</div>`
        : (a.statusText ? `<div class="hint" style="color:#60cdff; margin:0;">${esc(a.statusText)}</div>` : "");

      return `
        <div class="addon-card ${a.enabled ? "is-enabled" : ""}">
          <div>
            <div class="addon-head">
              <div class="addon-title">${esc(a.name)}</div>
              <div class="row" style="gap:4px;">${recTag}${badge}</div>
            </div>
            <div class="addon-desc" style="margin-top:6px;">${esc(a.desc)}</div>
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
        await fetch("/api/addons/toggle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, enabled }),
        });
        refreshAddonsStore();
      });
    });

    grid.querySelectorAll("[data-addon-install]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.addonInstall;
        const r = await fetch("/api/addons/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        const d = await r.json();
        if (d.openUrl) {
          window.open(d.openUrl, "_blank", "noopener");
        }
        refreshAddonsStore();
      });
    });
  }

  async function refreshAddonsStore() {
    try {
      const r = await fetch("/api/addons");
      if (!r.ok) return;
      const d = await r.json();
      cachedAddons = d.addons || [];
      applyAddonVisibility(cachedAddons);
      renderAddonsStore(cachedAddons);
      if (cachedAddons.some((a) => a.busy)) {
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = setTimeout(refreshAddonsStore, 1800);
      }
    } catch (_) {}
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
