/* AntSonic 5.1.2 — Multi-language UI (PL / EN / DE) */

(function () {
  const STORAGE_KEY = "antsonic_lang";

  const TRANSLATIONS = {
    pl: {
      nav_section: "Aplikacja",
      tab_player: "Odtwarzacz",
      tab_music: "Muzyka & Przeglądarka",
      tab_convert: "Konwertowanie",
      tab_monitor: "Podgląd dźwięku",
      tab_mixer: "Mikser 3D",
      tab_calibration: "Kalibracja",
      tab_dubbing: "Dubbing PL",
      tab_lektor: "Lektor AI",
      tab_settings: "Ustawienia",
      statusbar_ready: "AntSonic 3D • Gotowy",
      // Page headers
      h_player: "Odtwarzacz 3D AntSonic",
      sub_player: "Odtwarzanie 8-kanałowych pakietów .myatmos (5.1.2) z przestrzennym silnikiem HRTF / AC-3",
      h_music: "Muzyka & Przeglądarka (5.1.2)",
      sub_music: "Zaloguj się raz w Spotify, YouTube Music lub YouTube bezpośrednio w oknie aplikacji — albo wgraj własne MP3/MP4. Wszystko gra na wszystkich 8 kanałach.",
      h_convert: "Konwertowanie Filmów 5.1.2 + Mapa 8 Kanałów",
      sub_convert: "Dekodowanie przestrzenne 5.1.2, sprzętowa kompresja wideo GPU NVENC, eksport do 5.1 / Stereo oraz wykresy aktywności 8 kanałów",
      h_monitor: "Podgląd Dźwięku 3D (Na żywo)",
      sub_monitor: "Perspektywiczny widok pokoju z góry i z przodu (styl Miksera 3D), ruch obiektów 5.1.2, zwalnianie tempa i zapętlanie",
      h_mixer: "Mikser 3D & Pozycje Głośników",
      h_calibration: "Kalibracja Kina Domowego 5.1.2",
      h_dubbing: "Dubbing PL (AutoDub Studio)",
      h_lektor: "Lektor AI (Lektor Studio)",
      h_settings: "Ustawienia & Chmura",
      // Buttons
      btn_add_mp3: "+ Dodaj MP3 / MP4",
      btn_pick_convert: "Wybierz film i konwertuj...",
      btn_export_myatmos: "Konwertuj z .myatmos",
      btn_open_folder: "Otwórz folder",
      btn_analyze_8ch: "Analizuj 8 kanałów",
      btn_compress_gpu: "Kompresuj wybrany (GPU)",
      btn_go_convert: "Konwertowanie i wykresy 8ch",
      btn_go_dubbing: "Dodaj Polski Dubbing",
    },
    en: {
      nav_section: "Application",
      tab_player: "Player",
      tab_music: "Music & Browser",
      tab_convert: "Converter",
      tab_monitor: "Sound Monitor",
      tab_mixer: "3D Mixer",
      tab_calibration: "Calibration",
      tab_dubbing: "AI Dubbing",
      tab_lektor: "AI Voiceover",
      tab_settings: "Settings",
      statusbar_ready: "AntSonic 3D • Ready",
      // Page headers
      h_player: "AntSonic 3D Spatial Player",
      sub_player: "8-channel (5.1.2) spatial audio & video playback with HRTF / AC-3 home theater engine",
      h_music: "Music & Browser (5.1.2)",
      sub_music: "Sign in once to Spotify, YouTube Music, or YouTube directly inside the app — or drop your own MP3/MP4 files. Everything plays across all 8 channels.",
      h_convert: "5.1.2 Media Converter + 8-Channel Map",
      sub_convert: "Spatial 5.1.2 decoding, NVIDIA GPU NVENC compression, export to 5.1 / Stereo MP4, and 8-channel activity charts",
      h_monitor: "Live 3D Sound Monitor",
      sub_monitor: "Top and front perspective room views (3D Mixer style), live 5.1.2 object movement, slow-motion and loop controls",
      h_mixer: "3D Mixer & Speaker Positions",
      h_calibration: "5.1.2 Home Theater Calibration",
      h_dubbing: "AI Dubbing (AutoDub Studio)",
      h_lektor: "AI Voiceover (Lektor Studio)",
      h_settings: "Settings & Cloud",
      // Buttons
      btn_add_mp3: "+ Add MP3 / MP4",
      btn_pick_convert: "Pick movie & convert...",
      btn_export_myatmos: "Convert from .myatmos",
      btn_open_folder: "Open folder",
      btn_analyze_8ch: "Analyze 8 channels",
      btn_compress_gpu: "Compress selected (GPU)",
      btn_go_convert: "Converter & 8ch charts",
      btn_go_dubbing: "Add AI Dubbing",
    },
    de: {
      nav_section: "Anwendung",
      tab_player: "Player",
      tab_music: "Musik & Browser",
      tab_convert: "Konverter",
      tab_monitor: "Tonvorschau 3D",
      tab_mixer: "3D-Mixer",
      tab_calibration: "Kalibrierung",
      tab_dubbing: "KI-Synchronisation",
      tab_lektor: "KI-Sprecher",
      tab_settings: "Einstellungen",
      statusbar_ready: "AntSonic 3D • Bereit",
      // Page headers
      h_player: "AntSonic 3D Spatial Player",
      sub_player: "8-Kanal (5.1.2) Raumklang- und Videowiedergabe mit HRTF / AC-3 Heimkino-Engine",
      h_music: "Musik & Browser (5.1.2)",
      sub_music: "Melde dich einmalig bei Spotify, YouTube Music oder YouTube direkt in der App an — oder lade eigene MP3/MP4-Dateien. Alles spielt auf allen 8 Kanälen.",
      h_convert: "5.1.2 Medien-Konverter + 8-Kanal-Analyse",
      sub_convert: "Räumliche 5.1.2-Dekodierung, NVIDIA GPU NVENC-Kompression, Export zu 5.1 / Stereo MP4 und 8-Kanal-Diagramme",
      h_monitor: "3D-Tonvorschau (Live)",
      sub_monitor: "Perspektivische Raumansicht von oben und vorne (3D-Mixer-Stil), 5.1.2-Objektbewegung, Zeitlupe und Schleife",
      h_mixer: "3D-Mixer & Lautsprecherpositionen",
      h_calibration: "5.1.2 Heimkino-Kalibrierung",
      h_dubbing: "KI-Synchronisation (AutoDub Studio)",
      h_lektor: "KI-Sprecher (Lektor Studio)",
      h_settings: "Einstellungen & Cloud",
      // Buttons
      btn_add_mp3: "+ MP3 / MP4 hinzufügen",
      btn_pick_convert: "Film wählen & konvertieren...",
      btn_export_myatmos: "Aus .myatmos konvertieren",
      btn_open_folder: "Ordner öffnen",
      btn_analyze_8ch: "8 Kanäle analysieren",
      btn_compress_gpu: "Ausgewählte komprimieren (GPU)",
      btn_go_convert: "Konverter & 8-Kanal-Diagramme",
      btn_go_dubbing: "KI-Synchronisation hinzufügen",
    },
  };

  let currentLang = "pl";
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && TRANSLATIONS[saved]) currentLang = saved;
  } catch (_) {}

  function t(key) {
    const dict = TRANSLATIONS[currentLang] || TRANSLATIONS.pl;
    return dict[key] || TRANSLATIONS.pl[key] || key;
  }

  function applyLanguage(lang) {
    if (!TRANSLATIONS[lang]) lang = "pl";
    currentLang = lang;
    try { localStorage.setItem(STORAGE_KEY, lang); } catch (_) {}
    document.documentElement.lang = lang;

    // Sidebar nav buttons
    const navMap = {
      player: "tab_player",
      music: "tab_music",
      convert: "tab_convert",
      monitor: "tab_monitor",
      mixer: "tab_mixer",
      calibration: "tab_calibration",
      dubbing: "tab_dubbing",
      lektor: "tab_lektor",
      settings: "tab_settings",
    };
    document.querySelectorAll(".v2-nav-btn").forEach((btn) => {
      const key = navMap[btn.dataset.v2Tab];
      const sp = btn.querySelector("span");
      if (key && sp) sp.textContent = t(key);
    });

    const secLbl = document.querySelector(".nav-section-label");
    if (secLbl) secLbl.textContent = t("nav_section");

    const statusSpan = document.querySelector(".ide-statusbar-left span:last-child");
    if (statusSpan) statusSpan.textContent = t("statusbar_ready");

    // Page titles & subtitles
    const pageMap = [
      ["#v2PagePlayer .page-title", "h_player"],
      ["#v2PagePlayer .page-subtitle", "sub_player"],
      ["#v2PageMusic .page-title", "h_music"],
      ["#v2PageMusic .page-subtitle", "sub_music"],
      ["#v2PageConvert .page-title", "h_convert"],
      ["#v2PageConvert .page-subtitle", "sub_convert"],
      ["#v2PageMonitor .page-title", "h_monitor"],
      ["#v2PageMonitor .page-subtitle", "sub_monitor"],
      ["#v2PageMixer .page-title", "h_mixer"],
      ["#v2PageCalibration .page-title", "h_calibration"],
      ["#v2PageDubbing .page-title", "h_dubbing"],
      ["#v2PageLektor .page-title", "h_lektor"],
      ["#v2PageSettings .page-title", "h_settings"],
      ["#musicAddFilesBtn", "btn_add_mp3"],
      ["#pickPcMovieBtn", "btn_pick_convert"],
      ["#cvExportBtn", "btn_export_myatmos"],
      ["#cvOpenExportBtn", "btn_open_folder"],
      ["#cvAnalyzeBtn", "btn_analyze_8ch"],
      ["#cvCompressBtn", "btn_compress_gpu"],
      ["#goToConvertBtn", "btn_go_convert"],
      ["#goToDubbingBtn", "btn_go_dubbing"],
    ];
    pageMap.forEach(([sel, key]) => {
      const el = document.querySelector(sel);
      if (el) el.textContent = t(key);
    });

    // Update active breadcrumb
    const activeBtn = document.querySelector(".v2-nav-btn.active");
    const crumb = document.getElementById("v2Breadcrumb");
    if (activeBtn && crumb && navMap[activeBtn.dataset.v2Tab]) {
      crumb.textContent = t(navMap[activeBtn.dataset.v2Tab]);
    }

    // Highlight active language switcher button
    document.querySelectorAll("[data-lang-pick]").forEach((b) => {
      b.classList.toggle("primary", b.dataset.langPick === currentLang);
    });
  }

  function initI18n() {
    document.querySelectorAll("[data-lang-pick]").forEach((btn) => {
      btn.addEventListener("click", () => applyLanguage(btn.dataset.langPick));
    });
    applyLanguage(currentLang);
  }

  window.AntSonicI18n = { t, applyLanguage, getLang: () => currentLang };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initI18n);
  } else {
    initI18n();
  }
})();
