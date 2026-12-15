#!/usr/bin/env python3
"""
Real Browser E2E UI Test for MyAtmos 3D using Playwright (Chromium).
Verifies desktop & mobile viewports, zero console/page errors, and all 3 tabs:
  1. Headphones + Head Ear-Calibration
  2. Cinema 5.1.2 (Optical + Overhead + PC Mic + Live Capture)
  3. 3D Studio Mixer (Top + Front Canvases + Demo Object + Inspector)
"""

import sys
import threading
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import server


class MyAtmosBrowserUITest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.MyAtmosHandler)
        cls.port = cls.httpd.server_address[1]
        cls.url = f"http://127.0.0.1:{cls.port}/"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server.stop_autodub()
        server.stop_lektor()

    def test_full_ui_flows_zero_errors(self):
        console_errors = []
        page_errors = []

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1280, "height": 900})
            page = context.new_page()

            page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            # 1. Load main app (Tab: Odtwarzacz) & check library + YouTube buffer bar + Live MP4 button (no VOD buttons)
            page.goto(self.url, wait_until="networkidle")
            page.wait_for_selector("#libraryList .lib-item")
            self.assertEqual(page.locator("[data-stream-url]").count(), 0)
            self.assertTrue(page.locator("#openLiveMp4Btn").is_visible())
            self.assertTrue(page.locator("#seekBufferFill").count() == 1)
            self.assertGreater(page.locator("#libraryList .compress-gpu-btn").count(), 0)

            # 1b. Switch to Tab: Konwertowanie -> verify Cavern banner, NVENC modes & 8-channel activity charts
            page.click('[data-v2-tab="convert"]')
            self.assertTrue(page.locator("#v2PageConvert").is_visible())
            banner_text = page.locator("#convertBanner").inner_text()
            self.assertIn("CavernizeGUI.exe", banner_text)
            self.assertTrue(page.locator("#pcVideoModeSelect").is_visible())
            self.assertGreaterEqual(page.locator("#pcVideoModeSelect option").count(), 4)
            self.assertTrue(page.locator("#cvHeightCanvas").is_visible())
            page.wait_for_function("document.querySelectorAll('#cvPerChannelGrid canvas').length === 8", timeout=15000)
            page.click('[data-cv-filter="top"]')
            self.assertEqual(page.locator("#cvPerChannelGrid canvas").count(), 2)
            page.click('[data-cv-filter="all"]')
            self.assertEqual(page.locator("#cvPerChannelGrid canvas").count(), 8)

            # Return to Player & load demo_512.myatmos to verify live 3D telemetry state & Second Screen state wiring!
            page.click('[data-v2-tab="player"]')
            demo_row = page.locator("#libraryList .lib-item", has_text="demo_512.myatmos")
            demo_row.locator("button.primary").click()
            page.wait_for_function("window.getAtmosLiveTelemetry && window.getAtmosLiveTelemetry().loaded === true")
            tel = page.evaluate("window.getAtmosLiveTelemetry()")
            self.assertIn("Demo 5.1.2", tel["title"])

            # 2a. Switch to Tab: Podgląd dźwięku -> verify Mixer-3D style Top + Front canvases, Slow-mo, Loop & 8 VU meters
            page.click('[data-v2-tab="monitor"]')
            self.assertTrue(page.locator("#v2PageMonitor").is_visible())
            self.assertTrue(page.locator("#monTopCanvas").is_visible())
            self.assertTrue(page.locator("#monFrontCanvas").is_visible())
            self.assertTrue(page.locator("#monSpeedSelect").is_visible())
            self.assertTrue(page.locator("#monLoopBtn").is_visible())
            self.assertEqual(page.locator("#monVuGrid .mon-vu-item").count(), 8)
            page.click("#monLoopBtn")
            self.assertIn("WŁ", page.locator("#monLoopBtn").inner_text())
            page.click("#monLoopBtn")

            # 2b. Switch to Tab: Kalibracja -> check Head Ear Calibration
            page.click('[data-v2-tab="calibration"]')
            self.assertTrue(page.locator("#v2PageCalibration").is_visible())
            page.click("#toggleHeadCalBtn")
            self.assertTrue(page.locator("#headCalBox").is_visible())
            self.assertEqual(page.locator("[data-cal-dir]").count(), 6)

            # 3. Switch to Tab: Ustawienia -> check XTC, Cinema 5.1.2, Windows Displays & QR Code (no Smart Home / Cast)
            page.click('[data-v2-tab="settings"]')
            self.assertTrue(page.locator("#v2PageSettings").is_visible())
            self.assertEqual(page.locator("#smartHomePanel").count(), 0)
            self.assertEqual(page.locator("#castDeviceSelect").count(), 0)
            page.click("#deskXtcBtn")
            self.assertTrue(page.locator("#deskXtcPanel").is_visible())
            self.assertIn("ms", page.locator("#xtcMathBadge").inner_text())

            page.click("#tabCinemaBtn")
            self.assertTrue(page.locator("#cinemaPanel").is_visible())
            page.wait_for_function("document.querySelectorAll('#opticalDevSelect option').length > 0")
            page.wait_for_function("document.querySelectorAll('#pcMicSelect option').length > 0")
            page.wait_for_function("document.querySelectorAll('#liveSourceSelect option').length > 0")
            page.wait_for_function("document.querySelectorAll('#displaySelect option').length > 0")
            self.assertTrue(page.locator("#remoteQrImg").is_visible())

            # Verify "Wyślij film na Ekran 2" reads loaded movie filename cleanly
            page.click("#tabHeadphonesBtn")
            page.click("#tvSendMyAtmosBtn")
            page.wait_for_function("document.getElementById('displayStatusText').textContent.includes('demo_512.myatmos')")
            page.click("#tvStopBtn")

            # 4. Switch to Tab: Mikser 3D -> verify live movie badge reflects loaded movie + drag on canvas + add demo sound
            page.click('[data-v2-tab="mixer"]')
            self.assertTrue(page.locator("#v2PageMixer").is_visible())
            self.assertTrue(page.locator("#mixerTopCanvas").is_visible())
            self.assertTrue(page.locator("#mixerFrontCanvas").is_visible())
            page.wait_for_function("document.getElementById('mxLiveMovieBadge').textContent.includes('Demo 5.1.2')")
            page.wait_for_selector("#mixerInspector", state="visible")
            before_x = page.locator("#mxXVal").inner_text()
            box = page.locator("#mixerTopCanvas").bounding_box()
            page.mouse.move(box["x"] + box["width"] * 0.3, box["y"] + box["height"] * 0.3)
            page.mouse.down()
            page.mouse.move(box["x"] + box["width"] * 0.78, box["y"] + box["height"] * 0.72, steps=5)
            page.mouse.up()
            after_x = page.locator("#mxXVal").inner_text()
            self.assertNotEqual(before_x, after_x, "Dragging on 3D Mixer top canvas must move selected object X coordinate!")
            page.click("#mixerAddDemoBtn")
            self.assertEqual(page.locator("#mixerTrackList .mx-track-row").count(), 3)

            # 5. Switch to Tab 5: Dubbing PL -> verify NATIVE embedded AutoDub Studio (ZERO iframe!) + GPU Video Compression Select
            lib_hits = []
            page.on("request", lambda r: lib_hits.append(r.url) if "/api/library" in r.url else None)
            page.click('[data-v2-tab="dubbing"]')
            self.assertTrue(page.locator("#v2PageDubbing").is_visible())
            self.assertEqual(page.locator("#v2PageDubbing iframe").count(), 0, "Dubbing PL must be natively embedded without iframe!")
            page.wait_for_function(
                "document.getElementById('autodubStatusPill').textContent.includes('Silnik aktywny')",
                timeout=15000,
            )
            self.assertTrue(page.locator("#adGpuPill").is_visible())
            self.assertTrue(page.locator("#adCavernPill").is_visible())
            self.assertTrue(page.locator("#adPickMovieBtn").is_visible())
            self.assertTrue(page.locator("#adStartBtn").is_visible())
            self.assertTrue(page.locator("#adAutoAnalyzeBtn").is_visible())
            self.assertTrue(page.locator("#adVideoModeSelect").is_visible())
            self.assertGreaterEqual(page.locator("#adVideoModeSelect option").count(), 4)
            self.assertTrue(page.locator("#adSyncCanvas").is_visible())
            self.assertTrue(page.locator("#adHeightCanvas").is_visible())

            # 5b. Switch to Tab: Lektor AI -> verify NATIVE Fluent 2 Lektor Studio (ZERO iframe!)
            page.click('[data-v2-tab="lektor"]')
            self.assertTrue(page.locator("#v2PageLektor").is_visible())
            self.assertEqual(page.locator("#v2PageLektor iframe").count(), 0, "Lektor AI must be natively embedded without iframe!")
            page.wait_for_function(
                "document.querySelectorAll('#lkVoiceSelect option').length >= 2",
                timeout=20000,
            )
            voice_opts = page.locator("#lkVoiceSelect option").all_inner_texts()
            self.assertTrue(any("Kino 1" in t or "kino_1" in t.lower() for t in voice_opts), f"Expected Lektor Kino 1 in {voice_opts}")
            self.assertTrue(page.locator("#lkPickVideoBtn").is_visible())
            self.assertTrue(page.locator("#lkStartBtn").is_visible())

            # Check sub-tabs inside Lektor AI
            page.click('[data-lk-view="voices"]')
            self.assertTrue(page.locator("#lkViewVoices").is_visible())
            page.wait_for_selector("#lkVoicesList .lib-item")
            page.click('[data-lk-view="jobs"]')
            self.assertTrue(page.locator("#lkViewJobs").is_visible())
            page.click('[data-lk-view="settings"]')
            self.assertTrue(page.locator("#lkViewSettings").is_visible())
            page.wait_for_selector("#lkModelsList .lib-item")
            page.click('[data-lk-view="new"]')

            # Return to Player tab -> verify /api/library is auto-refreshed without manual F5!
            before_hits = len(lib_hits)
            page.click('[data-v2-tab="player"]')
            page.wait_for_function("n => true", arg=before_hits)
            for _ in range(20):
                if len(lib_hits) > before_hits:
                    break
                page.wait_for_timeout(50)
            self.assertGreater(len(lib_hits), before_hits, "Returning from Dubbing PL must auto-refresh /api/library!")

            # 6. Check Second Screen (/screen) has zero YouTube iframe & clean Fluent surface (polls every 450ms -> use domcontentloaded)
            page.goto(f"{self.url}screen", wait_until="domcontentloaded")
            page.wait_for_selector("#idleBox", state="visible")
            self.assertEqual(page.locator("iframe").count(), 0, "/screen must have zero YouTube/external iframes!")

            # 7. Check dedicated Phone Remote (/remote) on mobile viewport (390x844)
            page.set_viewport_size({"width": 390, "height": 844})
            page.goto(f"{self.url}remote", wait_until="networkidle")
            page.wait_for_function("document.querySelectorAll('#rmFilmSelect option').length > 0")
            overflow = page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth + 2")
            self.assertFalse(overflow, "Mobile /remote viewport has horizontal overflow!")

            # Also check main app mobile responsive bottom navigation (390x844)
            page.goto(self.url, wait_until="networkidle")
            main_overflow = page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth + 2")
            self.assertFalse(main_overflow, "Mobile main app viewport has horizontal overflow!")

            browser.close()

        self.assertEqual(console_errors, [], f"Console errors found: {console_errors}")
        self.assertEqual(page_errors, [], f"Uncaught page errors found: {page_errors}")


if __name__ == "__main__":
    unittest.main()
