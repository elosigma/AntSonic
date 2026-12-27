/* MyAtmos OS v2 — 7-Tab Navigation (incl. Konwertowanie 8ch, AutoDub Studio & Lektor AI), Windows Multi-Monitor & Remote QR */

(function () {
  const pages = {
    player: document.getElementById("v2PagePlayer"),
    music: document.getElementById("v2PageMusic"),
    sound_hub: document.getElementById("v2PageSoundHub"),
    addon_autoeq: document.getElementById("v2PageAddonAutoEq"),
    addon_headtracking: document.getElementById("v2PageAddonHeadTracking"),
    convert: document.getElementById("v2PageConvert"),
    monitor: document.getElementById("v2PageMonitor"),
    mixer: document.getElementById("v2PageMixer"),
    calibration: document.getElementById("v2PageCalibration"),
    settings: document.getElementById("v2PageSettings"),
    dubbing: document.getElementById("v2PageDubbing"),
    lektor: document.getElementById("v2PageLektor"),
    addon_ebu_adm: document.getElementById("v2PageAddonEbuAdm"),
    addon_subtitles: document.getElementById("v2PageAddonSubtitles"),
    addon_spotdl: document.getElementById("v2PageAddonSpotdl"),
    addon_upscaler: document.getElementById("v2PageAddonUpscaler"),
  };

  let currentTab = "player";

  async function ensureAndLoadAutodub(forceReload = false) {
    if (typeof window.initAutoDubNative === "function") {
      await window.initAutoDubNative(forceReload);
    }
  }

  async function ensureAndLoadLektor(forceReload = false) {
    if (typeof window.initLektorNative === "function") {
      await window.initLektorNative(forceReload);
    }
  }

  const TAB_TITLES = {
    player: "Filmy",
    music: "Muzyka",
    sound_hub: "Dźwięk 3D",
    addon_autoeq: "Profile słuchawek (AutoEQ)",
    addon_headtracking: "Head Tracking 3D",
    convert: "Konwertowanie 5.1.2",
    monitor: "Podgląd dźwięku 3D",
    mixer: "Mikser 3D",
    calibration: "Kalibracja",
    dubbing: "Dubbing PL (AutoDub Studio)",
    lektor: "Lektor AI (Lektor Studio)",
    addon_ebu_adm: "EBU ADM 3D",
    addon_subtitles: "Napisy AI",
    addon_spotdl: "Spotify Offline",
    addon_upscaler: "Upscaling 4K",
    settings: "Ustawienia",
  };

  function activateV2Tab(tabName) {
    const prevTab = currentTab;
    currentTab = tabName;

    const crumb = document.getElementById("v2Breadcrumb");
    if (crumb) {
      const i18nKey = `tab_${tabName}`;
      crumb.textContent = (window.AntSonicI18n && window.AntSonicI18n.t(i18nKey)) || TAB_TITLES[tabName] || tabName;
    }

    Object.entries(pages).forEach(([name, el]) => {
      if (el) el.classList.toggle("active-page", name === tabName);
    });
    const hubChildren = new Set(["convert", "monitor", "mixer", "calibration"]);
    document.querySelectorAll(".v2-nav-btn").forEach((btn) => {
      const match = btn.dataset.v2Tab === tabName || (btn.dataset.v2Tab === "sound_hub" && hubChildren.has(tabName));
      btn.classList.toggle("active", match);
    });

    const mixerPanel = document.getElementById("mixerPanel");
    if (mixerPanel) mixerPanel.style.display = "block";

    if (tabName !== "music" && typeof window.hideEmbeddedMusicBrowser === "function") {
      window.hideEmbeddedMusicBrowser();
    }
    if (tabName !== "monitor" && typeof window.stopMonitorLiveRoom === "function") {
      window.stopMonitorLiveRoom();
    }
    if (tabName !== "music") {
      document.body.classList.remove("music-browser-active");
    }

    if (tabName === "player") {
      if ((prevTab === "dubbing" || prevTab === "lektor" || prevTab === "convert") && typeof refreshLibrary === "function") {
        refreshLibrary();
      }
    } else if (tabName === "music") {
      if (typeof window.initMusicTab === "function") window.initMusicTab();
    } else if (tabName === "addon_autoeq" || tabName === "addon_headtracking") {
      if (typeof window.initHeadphonesTab === "function") window.initHeadphonesTab();
    } else if (tabName === "convert") {
      if (typeof window.initConverterTab === "function") window.initConverterTab();
      if (typeof fetchServerInfo === "function") fetchServerInfo();
    } else if (tabName === "monitor") {
      if (typeof window.ensureMonitorLiveRoom === "function") window.ensureMonitorLiveRoom();
    } else if (tabName === "dubbing") {
      ensureAndLoadAutodub(false);
    } else if (tabName === "lektor") {
      ensureAndLoadLektor(false);
    } else if (tabName === "settings") {
      if (typeof refreshCinemaDevices === "function") refreshCinemaDevices();
      if (typeof refreshLiveSources === "function") refreshLiveSources();
      loadWindowsDisplays();
      loadRemoteQr();
      loadGdriveCloudPanel();
      if (typeof window.refreshAddonsStore === "function") window.refreshAddonsStore();
    } else if (tabName === "calibration") {
      if (typeof refreshCinemaDevices === "function") refreshCinemaDevices();
      if (typeof drawRoom === "function") drawRoom();
      if (typeof window.initVirtualRoom === "function") window.initVirtualRoom();
      if (typeof window.ensureCalLiveRoom === "function") window.ensureCalLiveRoom();
    }
  }

  document.querySelectorAll(".v2-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => activateV2Tab(btn.dataset.v2Tab));
  });
  document.querySelectorAll("[data-hub-open]").forEach((btn) => {
    btn.addEventListener("click", () => activateV2Tab(btn.dataset.hubOpen));
  });
  document.querySelectorAll("[data-hub-back]").forEach((btn) => {
    btn.addEventListener("click", () => activateV2Tab(btn.dataset.hubBack));
  });

  const goToDubbingBtn = document.getElementById("goToDubbingBtn");
  if (goToDubbingBtn) {
    goToDubbingBtn.addEventListener("click", () => activateV2Tab("dubbing"));
  }

  const goToConvertBtn = document.getElementById("goToConvertBtn");
  if (goToConvertBtn) {
    goToConvertBtn.addEventListener("click", () => activateV2Tab("convert"));
  }

  const topbarHeadphonesQuickBtn = document.getElementById("topbarHeadphonesQuickBtn");
  if (topbarHeadphonesQuickBtn) {
    topbarHeadphonesQuickBtn.addEventListener("click", () => activateV2Tab("addon_autoeq"));
  }
  const playerGoHeadphonesBtn = document.getElementById("playerGoHeadphonesBtn");
  if (playerGoHeadphonesBtn) {
    playerGoHeadphonesBtn.addEventListener("click", () => activateV2Tab("addon_autoeq"));
  }

  // Settings 4 clean sub-tabs
  const settingsPanes = {
    audio: document.getElementById("setPaneAudio"),
    addons: document.getElementById("setPaneAddons"),
    screens: document.getElementById("setPaneScreens"),
    cloud: document.getElementById("setPaneCloud"),
  };
  document.querySelectorAll(".settings-subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.setPane;
      document.querySelectorAll(".settings-subtab").forEach((b) => b.classList.toggle("active", b === btn));
      Object.entries(settingsPanes).forEach(([k, el]) => {
        if (el) el.classList.toggle("active", k === target);
      });
      if (target === "addons" && typeof window.refreshAddonsStore === "function") {
        window.refreshAddonsStore();
      }
    });
  });

  const autodubReloadBtn = document.getElementById("autodubReloadBtn");
  if (autodubReloadBtn) {
    autodubReloadBtn.addEventListener("click", () => ensureAndLoadAutodub(true));
  }

  // Windows Multi-Monitor / Second Screen selector
  async function loadWindowsDisplays() {
    const sel = document.getElementById("displaySelect");
    const status = document.getElementById("displayStatusText");
    if (!sel) return;
    try {
      const res = await fetch("/api/displays");
      if (!res.ok) return;
      const data = await res.json();
      const list = data.displays || [];
      sel.innerHTML = "";
      let defaultIdx = 0;
      list.forEach((d) => {
        const opt = document.createElement("option");
        opt.value = String(d.index);
        opt.textContent = d.name;
        sel.appendChild(opt);
        if (!d.primary) defaultIdx = d.index;
      });
      sel.value = String(defaultIdx);
      if (status) {
        status.textContent = list.length > 1
          ? `Wykryto ${list.length} ekrany. Wybierz monitor lub TV i otwórz okno kinowe.`
          : "Wykryto 1 ekran. Podłącz drugi monitor lub TV przez HDMI, a następnie kliknij Odśwież.";
      }
    } catch (_) {}
  }

  const refreshDisplaysBtn = document.getElementById("refreshDisplaysBtn");
  if (refreshDisplaysBtn) refreshDisplaysBtn.addEventListener("click", loadWindowsDisplays);

  const openSelectedDisplayBtn = document.getElementById("openSelectedDisplayBtn");
  if (openSelectedDisplayBtn) {
    openSelectedDisplayBtn.addEventListener("click", async () => {
      const sel = document.getElementById("displaySelect");
      const status = document.getElementById("displayStatusText");
      const idx = sel ? parseInt(sel.value || "0", 10) : 0;
      try {
        const res = await fetch("/api/displays/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ displayIndex: idx }),
        });
        const data = await res.json();
        if (status) {
          status.textContent = data.ok
            ? `Otwarto okno kinowe na: ${data.display?.name || "wybranym ekranie"}`
            : (data.error || "Nie udało się otworzyć ekranu.");
        }
      } catch (err) {
        if (status) status.textContent = `Błąd: ${err.message}`;
      }
    });
  }

  const tvSendMyAtmosBtn = document.getElementById("tvSendMyAtmosBtn");
  if (tvSendMyAtmosBtn) {
    tvSendMyAtmosBtn.addEventListener("click", async () => {
      const status = document.getElementById("displayStatusText");
      const filename = typeof window.getLoadedMyAtmosFilename === "function"
        ? window.getLoadedMyAtmosFilename()
        : null;
      if (!filename) {
        if (status) status.textContent = "Najpierw załaduj film .myatmos w zakładce Odtwarzacz.";
        return;
      }
      const res = await fetch("/api/screen/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "play_myatmos", filename, playOnHardware: false }),
      });
      const data = await res.json();
      if (status) {
        status.textContent = data.ok
          ? `Wysłano film „${filename}” na Drugi Ekran.`
          : (data.error || "Nie udało się wysłać filmu na Drugi Ekran.");
      }
    });
  }

  const tvStopBtn = document.getElementById("tvStopBtn");
  if (tvStopBtn) {
    tvStopBtn.addEventListener("click", async () => {
      const status = document.getElementById("displayStatusText");
      await fetch("/api/screen/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      });
      if (status) status.textContent = "Zatrzymano odtwarzanie na Drugim Ekranie.";
    });
  }

  // Load Phone Remote QR Code for port 8800
  async function loadRemoteQr() {
    try {
      const res = await fetch("/api/info");
      if (!res.ok) return;
      const info = await res.json();
      const remoteUrl = info.remoteUrl || `${window.location.origin}/remote`;
      const lbl = document.getElementById("remoteUrlLabel");
      const link = document.getElementById("remoteDirectLink");
      const img = document.getElementById("remoteQrImg");
      if (lbl) lbl.textContent = remoteUrl;
      if (link) link.href = remoteUrl;
      if (img) {
        img.src = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=6&data=${encodeURIComponent(remoteUrl)}`;
      }
    } catch (_) {}
  }

  // Google Drive Cloud Sync & Phone <-> PC Library Connector
  const DEFAULT_GDRIVE_URL = "";

  async function loadGdriveCloudPanel() {
    const pill = document.getElementById("gdStatusPill");
    const status = document.getElementById("gdStatusText");
    const urlInput = document.getElementById("gdFolderUrlInput");
    const pcInput = document.getElementById("pcServerUrlInput");

    const savedUrl = localStorage.getItem("myatmos_gdrive_url") || DEFAULT_GDRIVE_URL;
    const savedPc = localStorage.getItem("myatmos_pc_server_url") || "";
    if (urlInput && !urlInput.value) urlInput.value = savedUrl;
    if (pcInput && !pcInput.value && savedPc) pcInput.value = savedPc;

    try {
      const res = await fetch("/api/gdrive/status");
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (pill) {
        pill.textContent = data.available ? `Google Drive: OK (${data.fileCount} filmów)` : "Google Drive: brak H:\\";
      }
      if (status) {
        status.textContent = data.available
          ? `Aktywny folder chmury: ${data.dir} (${data.fileCount} plików .myatmos). Nowe filmy z Konwertera, Dubbingu i Lektora kopiują się automatycznie.`
          : "Nie wykryto dysku H:\\Mój dysk\\MyAtmos (tryb mobilny / offline).";
      }
      if (urlInput && data.gdriveFolderUrl) {
        urlInput.value = data.gdriveFolderUrl;
        localStorage.setItem("myatmos_gdrive_url", data.gdriveFolderUrl);
      }
      if (pcInput && !pcInput.value && data.lanUrl) {
        pcInput.value = data.lanUrl;
      }
    } catch (_) {
      if (pill) pill.textContent = "Tryb mobilny (APK)";
    }
  }

  document.getElementById("gdSyncNowBtn")?.addEventListener("click", async () => {
    const btn = document.getElementById("gdSyncNowBtn");
    const status = document.getElementById("gdStatusText");
    if (btn) btn.disabled = true;
    if (status) status.textContent = "Synchronizowanie filmów z biblioteki na Dysk Google (H:\\Mój dysk\\MyAtmos\\Filmy)...";
    try {
      const res = await fetch("/api/gdrive/sync", { method: "POST" });
      const data = await res.json();
      if (status) {
        status.textContent = data.ok
          ? `Zsynchronizowano! Skopiowano: ${(data.copied || []).length}, już aktualnych: ${data.skipped || 0} → ${data.dir}`
          : (data.error || "Nie udało się zsynchronizować.");
      }
      await loadGdriveCloudPanel();
    } catch (err) {
      if (status) status.textContent = `Błąd synchronizacji: ${err.message}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById("gdSaveBtn")?.addEventListener("click", async () => {
    const urlInput = document.getElementById("gdFolderUrlInput");
    const status = document.getElementById("gdStatusText");
    const url = (urlInput?.value || "").trim();
    localStorage.setItem("myatmos_gdrive_url", url);
    try {
      const res = await fetch("/api/gdrive/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gdriveFolderUrl: url, autoSyncGdrive: true }),
      });
      const data = await res.json();
      if (status) {
        status.textContent = data.ok
          ? "Zapisano link do folderu Dysk Google."
          : (data.error || "Błąd zapisu linku.");
      }
    } catch (_) {
      if (status) status.textContent = "Zapisano link lokalnie w aplikacji.";
    }
  });

  function openGdriveFolder() {
    const url = (document.getElementById("gdFolderUrlInput")?.value || localStorage.getItem("myatmos_gdrive_url") || DEFAULT_GDRIVE_URL).trim();
    if (!url || !url.startsWith("http")) {
      activateV2Tab("settings");
      const cloudTab = document.querySelector('.settings-subtab[data-set-pane="cloud"]');
      if (cloudTab) cloudTab.click();
      const status = document.getElementById("gdStatusText");
      if (status) status.textContent = "Najpierw wklej link do swojego folderu Dysk Google poniżej i kliknij Zapisz link.";
      return;
    }
    window.open(url, "_blank", "noopener");
  }

  document.getElementById("gdOpenFolderBtn")?.addEventListener("click", openGdriveFolder);
  document.getElementById("playerGdriveBtn")?.addEventListener("click", openGdriveFolder);

  document.getElementById("pcServerConnectBtn")?.addEventListener("click", async () => {
    const raw = (document.getElementById("pcServerUrlInput")?.value || "").trim().replace(/\/+$/, "");
    const status = document.getElementById("pcServerStatusText");
    if (!raw || !raw.startsWith("http")) {
      if (status) status.textContent = "Podaj pełny adres komputera, np. http://192.168.1.50:8800";
      return;
    }
    localStorage.setItem("myatmos_pc_server_url", raw);
    if (status) status.textContent = `Łączenie z biblioteką PC: ${raw}...`;
    try {
      const res = await fetch(`${raw}/api/library`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const items = await res.json();
      if (status) status.textContent = `Połączono z PC! Wykryto ${items.length} filmów. Przełączam do Odtwarzacza...`;
      window.location.href = raw;
    } catch (err) {
      if (status) status.textContent = `Nie można połączyć z ${raw} (${err.message}). Sprawdź czy PC i telefon są w tym samym Wi-Fi.`;
    }
  });

  loadWindowsDisplays();
  loadRemoteQr();
  loadGdriveCloudPanel();
})();
