/* MyAtmos OS — Native Lektor AI (Lektor Studio GPU) Client
 * Zero iframe, 100% native Fluent 2 Mica UI, communicates with /api/lektor/* (proxied to 127.0.0.1:8860)
 */

(function () {
  const API = "/api/lektor";

  const STAGE_ORDER = ["extract", "transcribe", "translate", "tts", "mix"];
  const STAGE_LABELS = {
    extract: "Ekstrakcja audio 16 kHz",
    transcribe: "Transkrypcja faster-whisper (CUDA)",
    translate: "Tłumaczenie lektorskie Bielik (Ollama)",
    tts: "Synteza głosu Coqui XTTS v2 (CUDA)",
    mix: "Kinowy sidechain ducking i eksport",
    done: "Zakończono pomyślnie",
    cancelled: "Anulowano",
    error: "Błąd wykonania",
  };
  const STATUS_LABELS = {
    queued: "W kolejce",
    running: "W trakcie",
    completed: "Gotowe",
    done: "Gotowe",
    cancelled: "Anulowane",
    failed: "Błąd",
    error: "Błąd",
  };

  let initialized = false;
  let eventSource = null;
  let activeJobId = null;
  let lastDoneJobId = null;
  let currentVoices = [];
  let currentSettings = null;
  let previewObjectUrl = null;
  let boundEvents = false;

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showBanner(msg, isError = false) {
    const el = $("lkWarningBanner");
    if (!el) return;
    if (!msg) {
      el.style.display = "none";
      el.textContent = "";
      el.classList.remove("is-error");
      return;
    }
    el.textContent = msg;
    el.classList.toggle("is-error", !!isError);
    el.style.display = "block";
  }

  async function apiJson(path, options = {}) {
    const res = await fetch(`${API}${path}`, options);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (!res.ok) {
      const detail = (data && (data.detail || data.error)) || `HTTP ${res.status}`;
      const err = new Error(detail);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function setSubView(viewName) {
    document.querySelectorAll(".lk-subtab").forEach((btn) => {
      const active = btn.dataset.lkView === viewName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    const map = {
      new: "lkViewNew",
      jobs: "lkViewJobs",
      voices: "lkViewVoices",
      settings: "lkViewSettings",
    };
    Object.entries(map).forEach(([k, id]) => {
      const el = $(id);
      if (el) el.classList.toggle("active", k === viewName);
    });
    if (viewName === "jobs") loadJobs();
    if (viewName === "voices") loadVoices();
    if (viewName === "settings") {
      loadModelsStatus();
      loadSettings();
    }
  }

  function updateStageChips(currentStage, status) {
    const chips = document.querySelectorAll("#lkStageChips .lk-stage");
    const curIdx = STAGE_ORDER.indexOf(currentStage);
    chips.forEach((chip) => {
      const st = chip.dataset.stage;
      const idx = STAGE_ORDER.indexOf(st);
      chip.classList.remove("is-done", "is-active", "is-error");
      if (status === "done") {
        chip.classList.add("is-done");
      } else if (curIdx >= 0) {
        if (idx < curIdx) chip.classList.add("is-done");
        else if (idx === curIdx) chip.classList.add(status === "error" ? "is-error" : "is-active");
      }
    });
  }

  function renderActiveJob(job) {
    const pill = $("lkStatePill");
    const badge = $("lkActiveJobBadge");
    const title = $("lkStageTitle");
    const pctEl = $("lkProgressPct");
    const bar = $("lkProgressBar");
    const detail = $("lkProgressDetail");
    const live = $("lkLiveLine");
    const startBtn = $("lkStartBtn");
    const cancelBtn = $("lkCancelBtn");
    const doneActions = $("lkDoneActions");
    const consoleBox = $("lkConsoleBox");

    if (!job) {
      activeJobId = null;
      if (pill) {
        pill.textContent = "Bezczynny";
        pill.className = "pill";
      }
      if (badge) badge.textContent = "Brak aktywnego zadania";
      if (startBtn) startBtn.disabled = false;
      if (cancelBtn) cancelBtn.disabled = true;
      if (consoleBox) consoleBox.classList.remove("is-error");
      return;
    }

    const running = job.status === "running" || job.status === "queued";
    const isDone = job.status === "completed" || job.status === "done";
    const isErr = job.status === "failed" || job.status === "error";
    activeJobId = running ? job.id : null;
    if (isDone) lastDoneJobId = job.id;

    const rawProg = Number(job.progress || 0);
    const pct = Math.max(0, Math.min(100, Math.round(rawProg <= 1 && rawProg > 0 ? rawProg * 100 : rawProg)));
    if (pill) {
      pill.textContent = STATUS_LABELS[job.status] || job.status;
      pill.className = "pill" + (isDone ? " lk-pill-ok" : isErr ? " lk-pill-err" : running ? " lk-pill-run" : "");
    }
    if (badge) badge.textContent = `Zadanie #${job.id}`;
    if (title) title.textContent = STAGE_LABELS[job.stage] || job.stage || "Przetwarzanie";
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (bar) bar.style.width = `${pct}%`;
    if (detail) {
      detail.textContent = job.error
        ? `Błąd: ${job.error}`
        : (job.detail || job.message || "Przetwarzanie w toku...");
    }
    if (live && (job.live_line || job.message)) {
      live.textContent = job.live_line || job.message;
    }
    if (startBtn) startBtn.disabled = running;
    if (cancelBtn) cancelBtn.disabled = !running;
    if (doneActions) doneActions.style.display = isDone ? "flex" : "none";
    if (consoleBox) consoleBox.classList.toggle("is-error", isErr);

    updateStageChips(job.stage, isDone ? "done" : isErr ? "error" : job.status);
  }

  function normalizeModelsList(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw.models)) return raw.models;
    const src = raw.models && typeof raw.models === "object" ? raw.models : raw;
    const labels = {
      whisper: "Whisper (transkrypcja)",
      ollama: "Ollama (tłumacz Bielik)",
      xtts: "Coqui XTTS v2 (lektor PL)",
    };
    const out = [];
    for (const key of ["whisper", "ollama", "xtts"]) {
      const m = src[key];
      if (m && typeof m === "object") {
        out.push({
          id: m.id || key,
          name: labels[key] || key,
          detail: m.detail || m.id || "",
          ready: !!m.ready,
        });
      }
    }
    return out;
  }

  function renderModels(raw) {
    const badge = $("lkModelsBadge");
    const listEl = $("lkModelsList");
    const items = normalizeModelsList(raw);
    const readyCount = items.filter((m) => m.ready).length;
    if (badge) {
      badge.textContent = `Modele: ${readyCount}/${items.length}`;
      badge.className = "pill" + (readyCount === items.length && items.length > 0 ? " lk-pill-ok" : " lk-pill-warn");
    }
    if (listEl) {
      if (!items.length) {
        listEl.innerHTML = '<div class="hint">Brak informacji o modelach.</div>';
      } else {
        listEl.innerHTML = items.map((m) => `
          <div class="lib-item">
            <div class="lib-meta">
              <div class="lib-title">${esc(m.name)}</div>
              <div class="lib-sub">${esc(m.detail || m.id || "")}</div>
            </div>
            <span class="pill ${m.ready ? "lk-pill-ok" : "lk-pill-warn"}">${m.ready ? "Gotowy" : "Brak"}</span>
          </div>
        `).join("");
      }
    }
  }

  async function loadSystem() {
    const gpuBadge = $("lkGpuBadge");
    try {
      const sys = await apiJson("/system");
      const gpu = sys.gpu || sys;
      if (gpuBadge) {
        const vramGb = gpu.vram_total_mb ? (gpu.vram_total_mb / 1024).toFixed(1) : (gpu.vram_gb || "?");
        const gpuLabel = gpu.cuda_available
          ? `GPU: ${gpu.name || gpu.gpu_name || "CUDA"} (${vramGb} GB)`
          : "CPU (brak CUDA)";
        gpuBadge.textContent = gpuLabel;
        gpuBadge.className = "pill" + (gpu.cuda_available ? " lk-pill-ok" : " lk-pill-warn");
      }
      if (sys.models) renderModels(sys.models);
      showBanner("");
      return sys;
    } catch (err) {
      if (gpuBadge) {
        gpuBadge.textContent = "Lektor AI: offline";
        gpuBadge.className = "pill lk-pill-err";
      }
      showBanner(`Silnik Lektor AI nie odpowiada: ${err.message}`, true);
      return null;
    }
  }

  async function loadModelsStatus() {
    const badge = $("lkModelsBadge");
    const listEl = $("lkModelsList");
    try {
      const data = await apiJson("/models/status");
      renderModels(data);
    } catch (err) {
      if (badge) badge.textContent = "Modele: błąd";
      if (listEl) listEl.innerHTML = `<div class="hint">Błąd sprawdzania modeli: ${esc(err.message)}</div>`;
    }
  }

  function populateVoiceSelects(voices, defaultVoiceId) {
    const targets = [$("lkVoiceSelect"), $("lkSetVoice")];
    targets.forEach((sel) => {
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = "";
      voices.forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v.id;
        opt.textContent = `${v.name}${v.duration_sec ? ` (${Number(v.duration_sec).toFixed(1)}s)` : ""}`;
        sel.appendChild(opt);
      });
      if (prev && voices.some((v) => v.id === prev)) {
        sel.value = prev;
      } else if (defaultVoiceId && voices.some((v) => v.id === defaultVoiceId)) {
        sel.value = defaultVoiceId;
      }
    });
  }

  async function loadVoices() {
    const listEl = $("lkVoicesList");
    try {
      const data = await apiJson("/voices");
      currentVoices = Array.isArray(data) ? data : (data.voices || []);
      populateVoiceSelects(currentVoices, currentSettings && currentSettings.default_voice_id);

      if (listEl) {
        if (!currentVoices.length) {
          listEl.innerHTML = '<div class="hint">Brak zainstalowanych głosów. Zaimportuj własną próbkę po lewej.</div>';
        } else {
          listEl.innerHTML = currentVoices.map((v) => {
            const isBuiltin = !!(v.is_builtin || v.builtin);
            const desc = v.description || v.notes || v.id;
            return `
            <div class="lib-item">
              <div class="lib-meta">
                <div class="lib-title">${esc(v.name)} ${isBuiltin ? '<span class="pill" style="margin-left:6px;">Wbudowany</span>' : ""}</div>
                <div class="lib-sub">${esc(desc)}</div>
              </div>
              <div class="row">
                <button data-lk-voice-preview="${esc(v.id)}">Odsłuch</button>
                ${!isBuiltin ? `<button data-lk-voice-delete="${esc(v.id)}" class="danger">Usuń</button>` : ""}
              </div>
            </div>
          `;
          }).join("");

          listEl.querySelectorAll("[data-lk-voice-preview]").forEach((btn) => {
            btn.addEventListener("click", () => previewVoice(btn.dataset.lkVoicePreview, btn));
          });
          listEl.querySelectorAll("[data-lk-voice-delete]").forEach((btn) => {
            btn.addEventListener("click", () => deleteVoice(btn.dataset.lkVoiceDelete));
          });
        }
      }
    } catch (err) {
      if (listEl) listEl.innerHTML = `<div class="hint">Błąd ładowania głosów: ${esc(err.message)}</div>`;
    }
  }

  async function previewVoice(voiceId, btn) {
    const box = $("lkPreviewBox");
    const audio = $("lkPreviewAudio");
    const label = $("lkPreviewLabel");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Synteza...";
    }
    try {
      const res = await fetch(`${API}/voices/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voice_id: voiceId,
          text: "To jest testowy odsłuch polskiego lektora filmowego w MyAtmos OS.",
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = URL.createObjectURL(blob);
      if (audio) {
        audio.src = previewObjectUrl;
        audio.play().catch(() => {});
      }
      if (label) label.textContent = `Odsłuch głosu: ${voiceId}`;
      if (box) box.style.display = "block";
    } catch (err) {
      showBanner(`Nie udało się wygenerować odsłuchu: ${err.message}`, true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Odsłuch";
      }
    }
  }

  async function deleteVoice(voiceId) {
    if (!window.confirm(`Usunąć głos „${voiceId}”?`)) return;
    try {
      await apiJson(`/voices/${encodeURIComponent(voiceId)}`, { method: "DELETE" });
      await loadVoices();
    } catch (err) {
      showBanner(`Błąd usuwania głosu: ${err.message}`, true);
    }
  }

  async function importVoice() {
    const nameEl = $("lkVoiceName");
    const notesEl = $("lkVoiceNotes");
    const fileEl = $("lkVoiceFile");
    const statusEl = $("lkVoiceImportStatus");
    const btn = $("lkImportVoiceBtn");

    const name = (nameEl && nameEl.value || "").trim();
    const file = fileEl && fileEl.files && fileEl.files[0];
    if (!name) {
      if (statusEl) statusEl.textContent = "Podaj nazwę głosu.";
      return;
    }
    if (!file) {
      if (statusEl) statusEl.textContent = "Wybierz plik audio (WAV, MP3, FLAC, OGG, M4A).";
      return;
    }

    const fd = new FormData();
    fd.append("name", name);
    fd.append("description", (notesEl && notesEl.value || "").trim());
    fd.append("file", file);

    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = "Normalizowanie próbki do 24 kHz mono WAV...";
    try {
      await apiJson("/voices/import", { method: "POST", body: fd });
      if (statusEl) statusEl.textContent = `Dodano głos „${name}”.`;
      if (nameEl) nameEl.value = "";
      if (notesEl) notesEl.value = "";
      if (fileEl) fileEl.value = "";
      await loadVoices();
    } catch (err) {
      if (statusEl) statusEl.textContent = `Błąd importu: ${err.message}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function loadSettings() {
    try {
      const s = await apiJson("/settings");
      currentSettings = s;
      if ($("lkSetOllamaModel")) $("lkSetOllamaModel").value = s.ollama_model || "";
      if ($("lkSetOutputFormat")) $("lkSetOutputFormat").value = s.output_format || "mkv";
      if ($("lkSetDuckingDb")) $("lkSetDuckingDb").value = String(s.ducking_db ?? -7.0);
      if ($("lkSetLektorVolDb")) $("lkSetLektorVolDb").value = String(s.lektor_volume_db ?? 0.0);
      if ($("lkSetKeepOriginal")) $("lkSetKeepOriginal").checked = s.keep_original_track !== false;
      if ($("lkSetOutputDir")) $("lkSetOutputDir").value = s.output_dir || "";
      if ($("lkOutputDir") && !$("lkOutputDir").value) $("lkOutputDir").value = s.output_dir || "";
      if ($("lkKeepOriginalTrack")) $("lkKeepOriginalTrack").checked = s.keep_original_track !== false;
      populateVoiceSelects(currentVoices, s.default_voice_id);
    } catch (err) {
      if ($("lkSettingsStatus")) $("lkSettingsStatus").textContent = `Błąd odczytu ustawień: ${err.message}`;
    }
  }

  async function saveSettings() {
    const statusEl = $("lkSettingsStatus");
    const payload = {
      ollama_model: ($("lkSetOllamaModel")?.value || "").trim(),
      output_format: $("lkSetOutputFormat")?.value || "mkv",
      ducking_db: parseFloat($("lkSetDuckingDb")?.value || "-7"),
      lektor_volume_db: parseFloat($("lkSetLektorVolDb")?.value || "0"),
      keep_original_track: !!$("lkSetKeepOriginal")?.checked,
      default_voice_id: $("lkSetVoice")?.value || "lektor_kino_1",
      output_dir: ($("lkSetOutputDir")?.value || "").trim(),
    };
    if (statusEl) statusEl.textContent = "Zapisywanie...";
    try {
      currentSettings = await apiJson("/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if ($("lkOutputDir") && currentSettings.output_dir) {
        $("lkOutputDir").value = currentSettings.output_dir;
      }
      if (statusEl) statusEl.textContent = "Zapisano ustawienia Lektor AI.";
    } catch (err) {
      if (statusEl) statusEl.textContent = `Błąd zapisu: ${err.message}`;
    }
  }

  async function loadJobs() {
    const listEl = $("lkJobsList");
    try {
      const data = await apiJson("/jobs");
      const jobs = Array.isArray(data) ? data : (data.jobs || []);
      const active = jobs.find((j) => j.status === "running" || j.status === "queued");
      if (active) renderActiveJob(active);
      if (listEl) {
        if (!jobs.length) {
          listEl.innerHTML = '<div class="hint">Brak zapisanych zadań. Uruchom pierwszy film w zakładce „Nowy film”.</div>';
        } else {
          listEl.innerHTML = jobs.map((j) => {
            const canResume = j.status === "failed" || j.status === "error" || j.status === "cancelled";
            const canOpen = j.status === "completed" || j.status === "done";
            const rawP = Number(j.progress || 0);
            const pct = Math.round(rawP <= 1 && rawP > 0 ? rawP * 100 : rawP);
            const label = (j.video_path || j.input_path || j.id).split(/[\\/]/).pop();
            return `
              <div class="lib-item">
                <div class="lib-meta">
                  <div class="lib-title">${esc(label)}</div>
                  <div class="lib-sub">
                    #${esc(j.id)} • ${esc(STATUS_LABELS[j.status] || j.status)} (${pct}%) • Etap: ${esc(STAGE_LABELS[j.stage] || j.stage || "-")}
                    ${j.error ? ` • Błąd: ${esc(j.error)}` : ""}
                  </div>
                </div>
                <div class="row">
                  ${canResume ? `<button class="primary" data-lk-job-resume="${esc(j.id)}">Wznów</button>` : ""}
                  ${canOpen ? `<button data-lk-job-open="${esc(j.id)}">Folder</button><button data-lk-job-play="${esc(j.id)}">Odtwórz</button>` : ""}
                  ${j.status !== "running" ? `<button class="danger" data-lk-job-del="${esc(j.id)}">Usuń</button>` : ""}
                </div>
              </div>
            `;
          }).join("");

          listEl.querySelectorAll("[data-lk-job-resume]").forEach((b) => {
            b.addEventListener("click", () => resumeJob(b.dataset.lkJobResume));
          });
          listEl.querySelectorAll("[data-lk-job-open]").forEach((b) => {
            b.addEventListener("click", () => apiJson(`/jobs/${encodeURIComponent(b.dataset.lkJobOpen)}/open-folder`, { method: "POST" }).catch((e) => showBanner(e.message, true)));
          });
          listEl.querySelectorAll("[data-lk-job-play]").forEach((b) => {
            b.addEventListener("click", () => apiJson(`/jobs/${encodeURIComponent(b.dataset.lkJobPlay)}/play`, { method: "POST" }).catch((e) => showBanner(e.message, true)));
          });
          listEl.querySelectorAll("[data-lk-job-del]").forEach((b) => {
            b.addEventListener("click", () => deleteJob(b.dataset.lkJobDel));
          });
        }
      }
    } catch (err) {
      if (listEl) listEl.innerHTML = `<div class="hint">Błąd odczytu historii: ${esc(err.message)}</div>`;
    }
  }

  async function resumeJob(jobId) {
    showBanner("");
    try {
      const job = await apiJson(`/jobs/${encodeURIComponent(jobId)}/resume`, { method: "POST" });
      renderActiveJob(job);
      setSubView("new");
    } catch (err) {
      showBanner(err.message, true);
    }
  }

  async function deleteJob(jobId) {
    if (!window.confirm(`Usunąć zadanie #${jobId} wraz z plikami tymczasowymi?`)) return;
    try {
      await apiJson(`/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
      await loadJobs();
    } catch (err) {
      showBanner(`Nie udało się usunąć zadania: ${err.message}`, true);
    }
  }

  async function probeSelectedVideo() {
    const inputPath = ($("lkInputPath")?.value || "").trim();
    const infoEl = $("lkProbeInfo");
    const streamSel = $("lkAudioStreamSelect");
    if (!inputPath) {
      if (infoEl) infoEl.textContent = "Najpierw wybierz lub wpisz ścieżkę pliku filmowego.";
      return;
    }
    if (infoEl) infoEl.textContent = "Analizowanie strumieni audio/wideo (ffprobe)...";
    try {
      const p = await apiJson("/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: inputPath }),
      });
      const durSec = Number(p.duration || p.duration_sec || 0);
      const durMin = durSec ? `${Math.floor(durSec / 60)}m ${Math.round(durSec % 60)}s` : "?";
      const streams = p.audio_streams || [];
      if (infoEl) {
        infoEl.textContent = `Wykryto: ${p.video_codec || "video"} • Czas: ${durMin} • Ścieżki audio: ${streams.length}`;
      }
      if (streamSel) {
        streamSel.innerHTML = "";
        if (!streams.length) {
          const opt = document.createElement("option");
          opt.value = "0";
          opt.textContent = "Domyślna (#0)";
          streamSel.appendChild(opt);
        } else {
          streams.forEach((s, idx) => {
            const opt = document.createElement("option");
            const sIdx = s.index ?? s.audio_index ?? idx;
            opt.value = String(sIdx);
            opt.textContent = `#${sIdx} — ${(s.language || "und").toUpperCase()} • ${s.codec || "audio"} • ${s.channels || "?"}ch${s.title ? ` (${s.title})` : ""}`;
            streamSel.appendChild(opt);
          });
        }
      }
    } catch (err) {
      if (infoEl) infoEl.textContent = `Błąd analizy pliku: ${err.message}`;
    }
  }

  async function pickVideo() {
    try {
      if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.pick_movie_file === "function") {
        const picked = await window.pywebview.api.pick_movie_file();
        if (picked && picked.cancelled) return;
        if (picked && picked.ok && picked.path && $("lkInputPath")) {
          $("lkInputPath").value = picked.path;
          await probeSelectedVideo();
          return;
        }
      }
      const res = await apiJson("/dialog/pick-video", { method: "POST" });
      if (res && res.path && $("lkInputPath")) {
        $("lkInputPath").value = res.path;
        await probeSelectedVideo();
      }
    } catch (err) {
      showBanner(`Nie udało się otworzyć okna wyboru pliku: ${err.message}`, true);
    }
  }

  async function pickSubtitle() {
    try {
      if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.pick_subtitle_file === "function") {
        const picked = await window.pywebview.api.pick_subtitle_file();
        if (picked && picked.cancelled) return;
        if (picked && picked.ok && picked.path && $("lkSubtitlePath")) {
          $("lkSubtitlePath").value = picked.path;
          return;
        }
      }
      const res = await apiJson("/dialog/pick-subtitle", { method: "POST" });
      if (res && res.path && $("lkSubtitlePath")) {
        $("lkSubtitlePath").value = res.path;
      }
    } catch (err) {
      showBanner(`Nie udało się wybrać pliku napisów: ${err.message}`, true);
    }
  }

  async function pickOutputFolder() {
    try {
      const res = await apiJson("/dialog/pick-folder", { method: "POST" });
      if (res && res.path && $("lkOutputDir")) {
        $("lkOutputDir").value = res.path;
      }
    } catch (err) {
      showBanner(`Nie udało się wybrać folderu: ${err.message}`, true);
    }
  }

  async function startJob() {
    showBanner("");
    const inputPath = ($("lkInputPath")?.value || "").trim();
    if (!inputPath) {
      showBanner("Wybierz najpierw plik filmowy (MKV / MP4).", true);
      return;
    }
    const duckMap = { light: -5.0, medium: -7.0, strong: -11.0 };
    const duckChoice = $("lkDuckingSelect")?.value || "medium";
    const keepOrig = !!$("lkKeepOriginalTrack")?.checked;
    if (currentSettings) {
      const updated = {
        ...currentSettings,
        ducking_db: duckMap[duckChoice] ?? -7.0,
        keep_original_track: keepOrig,
        output_dir: ($("lkOutputDir")?.value || "").trim() || currentSettings.output_dir,
      };
      try {
        currentSettings = await apiJson("/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updated),
        });
      } catch (_) {}
    }
    const subPath = ($("lkSubtitlePath")?.value || "").trim() || null;
    const subIsPl = $("lkSubtitleIsPolish") ? !!$("lkSubtitleIsPolish").checked : true;
    const payload = {
      video_path: inputPath,
      voice_id: $("lkVoiceSelect")?.value || "lektor_kino_1",
      audio_stream_index: parseInt($("lkAudioStreamSelect")?.value || "0", 10) || 0,
      source_lang: $("lkLanguageSelect")?.value || "auto",
      output_dir: ($("lkOutputDir")?.value || "").trim() || null,
      subtitle_path: subPath,
      subtitle_is_polish: subIsPl,
    };
    try {
      const job = await apiJson("/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      renderActiveJob(job);
      loadJobs();
    } catch (err) {
      showBanner(err.message, true);
    }
  }

  async function cancelJob() {
    try {
      await apiJson("/jobs/cancel", { method: "POST" });
    } catch (err) {
      showBanner(`Błąd anulowania: ${err.message}`, true);
    }
  }

  async function downloadModels() {
    const btn = $("lkDownloadModelsBtn");
    const statusEl = $("lkDownloadStatus");
    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = "Pobieranie brakujących modeli w tle... Śledź postęp powyżej.";
    try {
      await apiJson("/models/download", { method: "POST" });
      await loadModelsStatus();
      if (statusEl) statusEl.textContent = "Sprawdź status modeli powyżej.";
    } catch (err) {
      if (statusEl) statusEl.textContent = `Błąd pobierania: ${err.message}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function connectEvents() {
    if (eventSource) {
      try { eventSource.close(); } catch (_) {}
      eventSource = null;
    }
    try {
      eventSource = new EventSource(`${API}/events`);
      eventSource.onmessage = (ev) => {
        if (!ev.data) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "job_update" && msg.job) {
            renderActiveJob(msg.job);
            if (msg.job.status === "done" || msg.job.status === "error" || msg.job.status === "cancelled") {
              loadJobs();
            }
          } else if (msg.type === "live_line" && msg.text) {
            const live = $("lkLiveLine");
            if (live) live.textContent = msg.text;
          } else if (msg.type === "model_download" && msg.message) {
            const ds = $("lkDownloadStatus");
            if (ds) ds.textContent = msg.message;
            if (msg.done) loadModelsStatus();
          }
        } catch (_) {}
      };
    } catch (_) {}
  }

  function bindUiOnce() {
    if (boundEvents) return;
    boundEvents = true;

    document.querySelectorAll(".lk-subtab").forEach((btn) => {
      btn.addEventListener("click", () => setSubView(btn.dataset.lkView));
    });

    $("lkRefreshBtn")?.addEventListener("click", () => initLektorNative(true));
    $("lkPickVideoBtn")?.addEventListener("click", pickVideo);
    $("lkPickSubtitleBtn")?.addEventListener("click", pickSubtitle);
    $("lkClearSubtitleBtn")?.addEventListener("click", () => {
      if ($("lkSubtitlePath")) $("lkSubtitlePath").value = "";
    });
    $("lkProbeBtn")?.addEventListener("click", probeSelectedVideo);
    $("lkPickOutputBtn")?.addEventListener("click", pickOutputFolder);
    $("lkStartBtn")?.addEventListener("click", startJob);
    $("lkCancelBtn")?.addEventListener("click", cancelJob);
    $("lkReloadJobsBtn")?.addEventListener("click", loadJobs);
    $("lkReloadVoicesBtn")?.addEventListener("click", loadVoices);
    $("lkImportVoiceBtn")?.addEventListener("click", importVoice);
    $("lkDownloadModelsBtn")?.addEventListener("click", downloadModels);
    $("lkSaveSettingsBtn")?.addEventListener("click", saveSettings);

    $("lkBgGainSlider")?.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value || "0");
      const lbl = $("lkBgGainVal");
      if (lbl) lbl.textContent = `${v >= 0 ? "+" : ""}${v.toFixed(1)} dB`;
    });

    $("lkOpenOutputBtn")?.addEventListener("click", () => {
      if (lastDoneJobId) {
        apiJson(`/jobs/${encodeURIComponent(lastDoneJobId)}/open-folder`, { method: "POST" }).catch((e) => showBanner(e.message, true));
      }
    });
    $("lkPlayOutputBtn")?.addEventListener("click", () => {
      if (lastDoneJobId) {
        apiJson(`/jobs/${encodeURIComponent(lastDoneJobId)}/play`, { method: "POST" }).catch((e) => showBanner(e.message, true));
      }
    });
  }

  async function initLektorNative(forceReload = false) {
    bindUiOnce();
    if (initialized && !forceReload) return;
    initialized = true;

    const sys = await loadSystem();
    if (!sys) {
      initialized = false;
      return;
    }
    await Promise.all([loadSettings(), loadVoices(), loadJobs(), loadModelsStatus()]);
    connectEvents();
  }

  window.initLektorNative = initLektorNative;
})();
