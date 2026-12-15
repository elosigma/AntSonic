#!/usr/bin/env python3
"""
Prepare clean UTF-8 web assets + UNPACKED built-in Atmos demos + WebView-native
decodeAudioData() 8-channel engine for Android APK (fixes Android WebView blob/audio silence!).
"""

import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_WEB = ROOT / "web"
DST_WEB = ROOT / "android-apk" / "app" / "src" / "main" / "assets" / "web"
DST_WEB.mkdir(parents=True, exist_ok=True)

# 1. Pure UTF-8 copy of all web assets
for p in SRC_WEB.iterdir():
    if p.is_file() and p.suffix.lower() in (".html", ".js", ".css", ".json"):
        shutil.copy2(p, DST_WEB / p.name)

# 2. Rewrite absolute / paths to relative ./ paths in index.html using strict UTF-8
idx_path = DST_WEB / "index.html"
html = idx_path.read_text(encoding="utf-8")
for name in ("style.css", "manifest.json"):
    html = html.replace(f'href="/{name}"', f'href="./{name}"')
for name in ("app.js", "converter.js", "mixer.js", "autodub.js", "lektor.js", "v2_ui.js"):
    html = html.replace(f'src="/{name}"', f'src="./{name}"')
# Add our dedicated Android WebView offline AudioBuffer player script!
html = html.replace('<script src="./v2_ui.js"></script>', '<script src="./v2_ui.js"></script>\n  <script src="./apk_offline.js"></script>')
idx_path.write_text(html, encoding="utf-8")

assert "Odtwarzacz" in html and "Górne kanały" in html and "Słuchawki" in html and "dźwięku" in html
print("[OK] Pure UTF-8 verified in assets/web/index.html!")

# 3. Unpack built-in demo movies directly into assets/web/demos/<slug>/
#    so Android WebView streams video.mp4 directly via HTTPS WebViewAssetLoader (zero blob: bugs!)
demos_dir = DST_WEB / "demos"
if demos_dir.exists():
    shutil.rmtree(demos_dir)
demos_dir.mkdir(parents=True, exist_ok=True)

DEMO_MAP = [
    ("eac3_joc", "EAC3-JOC ATMOS.myatmos"),
    ("demo_512", "demo_512.myatmos"),
]
for slug, fn in DEMO_MAP:
    src_m = ROOT / "library" / fn
    if src_m.is_file():
        out_dir = demos_dir / slug
        out_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(src_m, "r") as zf:
            zf.extractall(out_dir)
        print(f"[OK] Unpacked offline demo into demos/{slug}/ ({src_m.stat().st_size / (1024 * 1024):.2f} MB)")

# 4. Write apk_offline.js: sample-accurate Web Audio decodeAudioData() 8-channel player for Android WebView!
apk_js = r'''/* Android WebView Offline 5.1.2 AudioBuffer Engine (zero blob:<audio> bugs, sample-accurate 8ch sync!) */

(function () {
  document.body.classList.add("apk-mode");
  const apkState = {
    active: false,
    buffers: null, // { front, center_lfe, surround, height } -> AudioBuffer
    sources: [],
    startCtxTime: 0,
    offsetSec: 0,
    duration: 0,
    playing: false,
  };

  function stopApkAudio() {
    for (const s of apkState.sources) {
      try { s.onended = null; s.stop(); s.disconnect(); } catch (_) {}
    }
    apkState.sources = [];
    apkState.playing = false;
  }

  function startApkAudioAt(sec) {
    if (!apkState.buffers) return;
    stopApkAudio();
    const ctx = ensureAudioContext();
    const clamped = Math.max(0, Math.min(apkState.duration - 0.05, sec));
    apkState.offsetSec = clamped;
    apkState.startCtxTime = ctx.currentTime;

    const pairs = [
      ["front", "FL", "FR"],
      ["center_lfe", "C", "LFE"],
      ["surround", "SL", "SR"],
      ["height", "TopL", "TopR"],
    ];

    for (const [key, chL, chR] of pairs) {
      const buf = apkState.buffers[key];
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const splitter = ctx.createChannelSplitter(2);
      src.connect(splitter);
      splitter.connect(state.gains[chL], 0);
      splitter.connect(state.gains[chR], 1);
      src.start(0, clamped);
      apkState.sources.push(src);
    }

    apkState.playing = true;
    if (els.video && els.video.src) {
      els.video.muted = true;
      els.video.currentTime = clamped;
      els.video.play().catch(() => {});
    }
    state.isPlaying = true;
    els.playBtn.textContent = "⏸ Pauza";
  }

  function pauseApkAudio() {
    if (apkState.playing && state.audioCtx) {
      apkState.offsetSec = Math.min(
        apkState.duration,
        apkState.offsetSec + (state.audioCtx.currentTime - apkState.startCtxTime)
      );
    }
    stopApkAudio();
    if (els.video) els.video.pause();
    state.isPlaying = false;
    els.playBtn.textContent = "▶ Odtwórz";
  }

  async function loadUnpackedDemo(slug, title) {
    try {
      pauseApkAudio();
      const ctx = ensureAudioContext();
      els.statusText.textContent = `⏳ Dekoduję 8 kanałów 5.1.2 (${title})...`;
      els.playBtn.disabled = true;

      const base = `./demos/${slug}`;
      const manifest = await (await fetch(`${base}/manifest.json`)).json();

      // Load and decode all 4 stereo AAC stems into Web Audio AudioBuffers in parallel!
      const keys = ["front", "center_lfe", "surround", "height"];
      const decoded = {};
      await Promise.all(keys.map(async (k) => {
        const resp = await fetch(`${base}/${manifest.stems[k]}`);
        if (!resp.ok) throw new Error(`Brak ${manifest.stems[k]} (HTTP ${resp.status})`);
        const ab = await resp.arrayBuffer();
        decoded[k] = await ctx.decodeAudioData(ab);
      }));

      apkState.active = true;
      apkState.buffers = decoded;
      apkState.duration = manifest.duration || decoded.front.duration;
      apkState.offsetSec = 0;

      if (manifest.hasVideo) {
        els.video.src = `${base}/video.mp4`;
        els.video.load();
        els.overlay.classList.add("hidden");
        els.fullscreenBtn.disabled = false;
      }

      state.loadedManifest = manifest;
      state.duration = apkState.duration;
      els.seekBar.max = apkState.duration;
      els.seekBar.value = 0;
      els.seekBar.disabled = false;
      els.playBtn.disabled = false;
      els.playBtn.textContent = "▶ Odtwórz";
      els.statusText.textContent = `✅ Gotowe (8 kanałów 5.1.2 w RAM): ${title} — kliknij ▶ Odtwórz!`;
      els.decoderBadge.textContent = "Offline WebView AudioBuffer 5.1.2";
      updateTimeDisplay(0, apkState.duration);
    } catch (err) {
      els.statusText.textContent = `❌ Błąd ładowania dema: ${err.message}`;
      console.error(err);
    }
  }

  // Override playBtn and seekBar cleanly when apkState.active is true!
  els.playBtn.addEventListener("click", (e) => {
    if (!apkState.active) return;
    e.stopImmediatePropagation();
    if (apkState.playing) pauseApkAudio();
    else startApkAudioAt(apkState.offsetSec);
  }, true);

  els.seekBar.addEventListener("input", (e) => {
    if (!apkState.active) return;
    e.stopImmediatePropagation();
    const t = parseFloat(els.seekBar.value) || 0;
    apkState.offsetSec = t;
    if (els.video) els.video.currentTime = t;
    updateTimeDisplay(t, apkState.duration);
    if (apkState.playing) startApkAudioAt(t);
  }, true);

  // Also upgrade local .myatmos file uploads to decodeAudioData() inside APK!
  els.localFileInput.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.stopImmediatePropagation();
    try {
      pauseApkAudio();
      const ctx = ensureAudioContext();
      els.statusText.textContent = `⏳ Rozpakowuję i dekoduję 8 kanałów z ${file.name}...`;
      const entries = await parseStoredZip(file);
      const manifest = JSON.parse(await entries["manifest.json"].text());

      const keys = ["front", "center_lfe", "surround", "height"];
      const decoded = {};
      for (const k of keys) {
        const ab = await entries[manifest.stems[k]].arrayBuffer();
        decoded[k] = await ctx.decodeAudioData(ab);
      }

      apkState.active = true;
      apkState.buffers = decoded;
      apkState.duration = manifest.duration || decoded.front.duration;
      apkState.offsetSec = 0;

      if (manifest.hasVideo && entries["video.mp4"]) {
        const vUrl = URL.createObjectURL(new Blob([entries["video.mp4"]], { type: "video/mp4" }));
        state.blobUrls.push(vUrl);
        els.video.src = vUrl;
        els.video.load();
        els.overlay.classList.add("hidden");
        els.fullscreenBtn.disabled = false;
      }

      state.loadedManifest = manifest;
      state.duration = apkState.duration;
      els.seekBar.max = apkState.duration;
      els.seekBar.value = 0;
      els.seekBar.disabled = false;
      els.playBtn.disabled = false;
      els.playBtn.textContent = "▶ Odtwórz";
      els.statusText.textContent = `✅ Gotowe (Offline 5.1.2): ${manifest.title} — kliknij ▶ Odtwórz!`;
      updateTimeDisplay(0, apkState.duration);
    } catch (err) {
      els.statusText.textContent = `❌ Błąd pliku .myatmos: ${err.message}`;
    }
  }, true);

  // Smooth progress timer for AudioBuffer playback
  setInterval(() => {
    if (!apkState.active || !apkState.playing || !state.audioCtx) return;
    const cur = apkState.offsetSec + (state.audioCtx.currentTime - apkState.startCtxTime);
    if (cur >= apkState.duration) {
      pauseApkAudio();
      apkState.offsetSec = 0;
      els.seekBar.value = 0;
      updateTimeDisplay(0, apkState.duration);
      return;
    }
    els.seekBar.value = cur;
    updateTimeDisplay(cur, apkState.duration);
  }, 200);

  // Google Drive Buffered Streaming inside Android APK (2 MB temporary blocks, auto-cleaned on exit/end)
  function getAndroidProxyBase() {
    try {
      if (window.MyAtmosAndroid && typeof window.MyAtmosAndroid.getProxyUrl === "function") {
        return window.MyAtmosAndroid.getProxyUrl();
      }
    } catch (_) {}
    return "";
  }

  let activeGdriveFileId = null;

  async function loadGdriveMovie(fileId, title) {
    const proxy = getAndroidProxyBase();
    if (!proxy) {
      els.statusText.textContent = "Brak lokalnego proxy Androida.";
      return;
    }
    try {
      pauseApkAudio();
      apkState.active = false;
      activeGdriveFileId = fileId;
      els.statusText.textContent = `Łączenie z Dyskiem Google i odczyt spisu 5.1.2: ${title}...`;
      const res = await fetch(`${proxy}/gdrive/open/${encodeURIComponent(fileId)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const manifest = data.manifest || { title, hasVideo: true, stems: { front: "stem_front.m4a", center_lfe: "stem_center_lfe.m4a", surround: "stem_surround.m4a", height: "stem_height.m4a" } };
      const base = `${proxy}/gdrive/media/${encodeURIComponent(fileId)}`;
      const urls = {
        video: manifest.hasVideo ? `${base}/video.mp4` : null,
        front: `${base}/${encodeURIComponent(manifest.stems.front)}`,
        center_lfe: `${base}/${encodeURIComponent(manifest.stems.center_lfe)}`,
        surround: `${base}/${encodeURIComponent(manifest.stems.surround)}`,
        height: `${base}/${encodeURIComponent(manifest.stems.height)}`,
      };
      els.statusText.textContent = `Buforowanie początku filmu z Dysku Google (${data.totalSizeMB} MB)...`;
      await loadPackageUrls(manifest, urls);
      els.statusText.textContent = `Gotowe (Streaming z Dysku Google • tymczasowy bufor): ${manifest.title || title} — kliknij ▶ Odtwórz!`;
    } catch (err) {
      els.statusText.textContent = `Błąd ładowania z Dysku Google: ${err.message}`;
    }
  }

  // Update YouTube-style buffer bar from <video>.buffered while streaming from Google Drive
  setInterval(() => {
    if (!activeGdriveFileId || !els.video || !els.seekBufferFill) return;
    const dur = els.video.duration || state.duration || 0;
    if (dur > 0 && els.video.buffered && els.video.buffered.length > 0) {
      const endSec = els.video.buffered.end(els.video.buffered.length - 1);
      const pct = Math.min(100, Math.round((endSec / dur) * 100));
      els.seekBufferFill.style.width = `${pct}%`;
      if (els.streamBufferBadge) {
        els.streamBufferBadge.style.display = "inline-flex";
        els.streamBufferBadge.textContent = `Bufor Dysk Google: ${pct}%`;
      }
    }
  }, 500);

  // Auto-clean temporary cache when Google Drive movie finishes
  if (els.video) {
    els.video.addEventListener("ended", () => {
      const proxy = getAndroidProxyBase();
      if (activeGdriveFileId && proxy) {
        fetch(`${proxy}/gdrive/clear`, { method: "POST" }).catch(() => {});
        activeGdriveFileId = null;
      }
    });
  }

  // Render Google Drive cloud library + built-in offline demos in APK mode!
  async function renderApkLibrary() {
    const proxy = getAndroidProxyBase();
    const demos = [
      { slug: "eac3_joc", title: "EAC3-JOC ATMOS (Prawdziwy Dolby Atmos 5.1.2)", sub: "42 MB • Wbudowany w APK (działa offline)" },
      { slug: "demo_512", title: "Demo 5.1.2 (Test 8 kanałów + przelot nad głową)", sub: "0.5 MB • Wbudowany w APK (działa offline)" },
    ];
    els.libraryList.innerHTML = `<div class="hint" style="padding:8px;">Ładowanie Twojej biblioteki z Dysku Google...</div>`;

    let cloudMovies = [];
    if (proxy) {
      try {
        const folderParam = encodeURIComponent(localStorage.getItem("myatmos_gdrive_url") || "");
        const r = await fetch(`${proxy}/gdrive/list${folderParam ? `?folder=${folderParam}` : ""}`);
        if (r.ok) {
          const data = await r.json();
          if (data.ok && Array.isArray(data.movies)) cloudMovies = data.movies;
        }
      } catch (_) {}
    }

    els.libraryList.innerHTML = "";

    if (cloudMovies.length > 0) {
      const hdr = document.createElement("div");
      hdr.className = "hint";
      hdr.style.fontWeight = "600";
      hdr.textContent = `Twoje filmy z Dysku Google (${cloudMovies.length}) — streaming z tymczasowym buforem (auto-czyszczenie po wyjściu):`;
      els.libraryList.appendChild(hdr);

      for (const m of cloudMovies) {
        const row = document.createElement("div");
        row.className = "lib-item";
        row.innerHTML = `
          <div class="lib-meta">
            <div class="lib-title">${escapeHtml(m.title)}</div>
            <div class="lib-sub">${escapeHtml(m.filename)} • Dysk Google (buforowanie na żywo 5.1.2)</div>
          </div>
          <button class="primary">Załaduj</button>
        `;
        row.querySelector("button").addEventListener("click", () => loadGdriveMovie(m.id, m.title));
        els.libraryList.appendChild(row);
      }
    } else {
      const empty = document.createElement("div");
      empty.className = "hint";
      empty.textContent = "Brak połączenia z Dyskiem Google (tryb offline) — dostępne wbudowane dema oraz pliki lokalne:";
      els.libraryList.appendChild(empty);
    }

    for (const d of demos) {
      const row = document.createElement("div");
      row.className = "lib-item";
      row.innerHTML = `
        <div class="lib-meta">
          <div class="lib-title">${escapeHtml(d.title)}</div>
          <div class="lib-sub">${escapeHtml(d.sub)}</div>
        </div>
        <button>Demo offline</button>
      `;
      row.querySelector("button").addEventListener("click", () => {
        activeGdriveFileId = null;
        loadUnpackedDemo(d.slug, d.title);
      });
      els.libraryList.appendChild(row);
    }
  }

  // Run after initial refreshLibrary() fails in offline APK
  setTimeout(renderApkLibrary, 350);
})();
'''

(DST_WEB / "apk_offline.js").write_text(apk_js, encoding="utf-8")
print("[OK] Written apk_offline.js (WebView AudioBuffer 5.1.2 engine)!")
