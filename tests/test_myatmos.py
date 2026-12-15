#!/usr/bin/env python3
"""
Automated Security, Audit & Functional Test Suite for MyAtmos OS 3D.
Run: python -m unittest discover -s tests -v
"""

import hashlib
import json
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import cinema_engine as ce
import convert as converter
import live_capture as lc
import server


class MyAtmosTestSuite(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.MyAtmosHandler)
        cls.port = cls.httpd.server_address[1]
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server.stop_lektor()
        server.stop_autodub()

    # ---------------- SECURITY & AUDIT TESTS ----------------
    def test_security_headers_on_static_api_and_media(self):
        for path in ("/", "/api/info", "/media/demo_512.myatmos/stem_height.m4a"):
            with urllib.request.urlopen(f"{self.base}{path}") as r:
                self.assertEqual(r.status, 200)
                self.assertEqual(r.headers.get("X-Content-Type-Options"), "nosniff")
                self.assertEqual(r.headers.get("X-Frame-Options"), "SAMEORIGIN")
                self.assertEqual(r.headers.get("Referrer-Policy"), "no-referrer")

    def test_path_traversal_and_drive_relative_blocked(self):
        for bad_url in (
            f"{self.base}/../server.py",
            f"{self.base}/media/..%2Fserver.py/manifest.json",
            f"{self.base}/media/..%5Cserver.py/manifest.json",
            f"{self.base}/media/C%3Ademo_512.myatmos/manifest.json",
            f"{self.base}/media/calibration.json/manifest.json",
        ):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(bad_url)
            self.assertIn(ctx.exception.code, (400, 403, 404))

        # Also test POST /api/cinema/load rejects non-.myatmos or drive-relative names
        for bad_name in ("../calibration.json", "C:demo_512.myatmos", "calibration.json"):
            req = urllib.request.Request(
                f"{self.base}/api/cinema/load",
                data=json.dumps({"filename": bad_name}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req)
            self.assertIn(ctx.exception.code, (400, 403, 404))

    def test_malformed_json_returns_400_cleanly(self):
        req = urllib.request.Request(
            f"{self.base}/api/screen/command",
            data=b"{broken-json",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req)
        self.assertEqual(ctx.exception.code, 400)

    def test_zip_slip_in_manifest_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            bad_zip = Path(td) / "evil.myatmos"
            manifest = {
                "title": "Evil",
                "stems": {
                    "front": "../../evil.m4a",
                    "center_lfe": "stem_center_lfe.m4a",
                    "surround": "stem_surround.m4a",
                    "height": "stem_height.m4a",
                },
            }
            with zipfile.ZipFile(bad_zip, "w", compression=zipfile.ZIP_STORED) as zf:
                zf.writestr("manifest.json", json.dumps(manifest))
                zf.writestr("../../evil.m4a", b"dummy")
            eng = ce.Cinema512Engine()
            with self.assertRaises(ValueError):
                eng.load_myatmos(bad_zip)

    def test_localhost_guard_rejects_lan_ip_on_privileged_routes(self):
        handler = object.__new__(server.MyAtmosHandler)
        handler.client_address = ("127.0.0.1", 50000)
        self.assertTrue(handler.is_localhost_client())
        handler.client_address = ("::1", 50000)
        self.assertTrue(handler.is_localhost_client())
        handler.client_address = ("192.168.1.99", 50000)
        self.assertFalse(handler.is_localhost_client())

    def test_removed_leftovers_smarthome_chromecast_and_youtube(self):
        self.assertFalse((ROOT / "smarthome.py").exists(), "smarthome.py leftover should be removed")
        self.assertFalse((ROOT / "smarthome.json").exists(), "smarthome.json leftover should be removed")
        self.assertFalse((ROOT / "web" / "smarthome.js").exists(), "web/smarthome.js leftover should be removed")

        for dead_get in ("/smarthome.js", "/api/smarthome/state", "/api/chromecast/discover"):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(f"{self.base}{dead_get}")
            self.assertEqual(ctx.exception.code, 404)

        for dead_post in ("/api/smarthome/toggle", "/api/smarthome/scene", "/api/chromecast/cast"):
            req = urllib.request.Request(
                f"{self.base}{dead_post}",
                data=b"{}",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req)
            self.assertEqual(ctx.exception.code, 404)

        # YouTube VOD mode in /api/screen/command must be rejected
        yt_req = urllib.request.Request(
            f"{self.base}/api/screen/command",
            data=json.dumps({"action": "play_youtube", "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(yt_req)
        self.assertEqual(ctx.exception.code, 400)

    def test_xss_escaping_in_frontend_js(self):
        app_js = (ROOT / "web" / "app.js").read_text(encoding="utf-8")
        mixer_js = (ROOT / "web" / "mixer.js").read_text(encoding="utf-8")
        self.assertIn("function escapeHtml(", app_js)
        self.assertIn("escapeHtml(manifest.title)", app_js)
        self.assertIn("escapeHtml(item.title)", app_js)
        self.assertIn("escapeHtml(obj.name)", mixer_js)
        for line in app_js.splitlines() + mixer_js.splitlines():
            if "innerHTML" in line:
                self.assertNotIn("${manifest.title}", line)
                self.assertNotIn("${item.title}", line)
                self.assertNotIn("${obj.name}", line)

    # ---------------- FUNCTIONAL API TESTS ----------------
    def test_static_assets_serve_200(self):
        for asset in ("/", "/remote", "/screen", "/app.js", "/converter.js", "/mixer.js", "/autodub.js", "/lektor.js", "/v2_ui.js", "/style.css", "/manifest.json"):
            with urllib.request.urlopen(f"{self.base}{asset}") as r:
                self.assertEqual(r.status, 200)
                self.assertGreater(len(r.read()), 100)

    def test_convert_analyze_8ch_and_live_mp4_stream_buffering(self):
        with urllib.request.urlopen(f"{self.base}/api/convert/analyze?filename=demo_512.myatmos", timeout=20) as r:
            self.assertEqual(r.status, 200)
            ana = json.loads(r.read().decode("utf-8"))
            self.assertTrue(ana["ok"])
            for ch in ("FL", "FR", "C", "LFE", "SL", "SR", "TopL", "TopR"):
                self.assertIn(ch, ana["channels"])
                self.assertIn(ch, ana["metrics"])
                self.assertGreater(len(ana["channels"][ch]), 5)

        with tempfile.TemporaryDirectory(prefix="myatmos_stream_test_") as td:
            src_mp4 = Path(td) / "ordinary_clip.mp4"
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y",
                    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=2",
                    "-f", "lavfi", "-i", "sine=frequency=520:sample_rate=48000:duration=2",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "128k",
                    str(src_mp4),
                ],
                check=True,
            )
            open_req = urllib.request.Request(
                f"{self.base}/api/stream/open",
                data=json.dumps({"path": str(src_mp4), "chunkSec": 5.0}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(open_req, timeout=15) as r:
                sess = json.loads(r.read().decode("utf-8"))
                self.assertTrue(sess["ok"])
                sid = sess["sessionId"]

            # Wait briefly for chunk 0 to buffer
            ready = False
            for _ in range(40):
                with urllib.request.urlopen(f"{self.base}/api/stream/status/{sid}", timeout=10) as r:
                    st = json.loads(r.read().decode("utf-8"))
                    if st["readyChunks"] >= 1 and st["bufferedPct"] > 0:
                        ready = True
                        break
                time.sleep(0.15)
            self.assertTrue(ready, "Live MP4 stream chunk 0 did not buffer in time!")

            # Verify HTTP Range 206 on video and chunk 0 height stem
            vreq = urllib.request.Request(f"{self.base}/api/stream/video/{sid}", headers={"Range": "bytes=0-255"})
            with urllib.request.urlopen(vreq, timeout=10) as r:
                self.assertEqual(r.status, 206)
                self.assertEqual(len(r.read()), 256)
            with urllib.request.urlopen(f"{self.base}/api/stream/chunk/{sid}/0/height", timeout=10) as r:
                self.assertEqual(r.status, 200)
                self.assertGreater(len(r.read()), 500)

            stop_req = urllib.request.Request(f"{self.base}/api/stream/stop", data=b"{}", headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(stop_req, timeout=10) as r:
                self.assertTrue(json.loads(r.read().decode("utf-8"))["ok"])

    # ---------------- LEKTOR AI PROXY & SECURITY TESTS ----------------
    def test_lektor_proxy_blocks_traversal_and_unknown_routes(self):
        for bad in (
            "/api/lektor/../etc/passwd",
            "/api/lektor/jobs/../../secret",
            "/api/lektor/unknown-endpoint",
        ):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(f"{self.base}{bad}")
            self.assertEqual(ctx.exception.code, 404)

    def test_lektor_proxy_system_voices_settings_and_jobs(self):
        with urllib.request.urlopen(f"{self.base}/api/lektor/system", timeout=30) as r:
            self.assertEqual(r.status, 200)
            sys_data = json.loads(r.read().decode("utf-8"))
            self.assertIn("gpu", sys_data)
            self.assertIn("cuda_available", sys_data["gpu"])
            self.assertIn("models", sys_data)

        with urllib.request.urlopen(f"{self.base}/api/lektor/voices", timeout=10) as r:
            voices_data = json.loads(r.read().decode("utf-8"))
            voices = voices_data if isinstance(voices_data, list) else voices_data.get("voices", [])
            ids = {v["id"] for v in voices}
            self.assertIn("lektor_kino_1", ids)
            self.assertIn("lektor_kino_2", ids)

        with urllib.request.urlopen(f"{self.base}/api/lektor/settings", timeout=10) as r:
            settings = json.loads(r.read().decode("utf-8"))
            self.assertIn("ducking_db", settings)
            self.assertIn("ollama_model", settings)

        with urllib.request.urlopen(f"{self.base}/api/lektor/jobs", timeout=10) as r:
            jobs = json.loads(r.read().decode("utf-8"))
            self.assertIsInstance(jobs, list)

    def test_dual_screen_myatmos_command_and_stop(self):
        req = urllib.request.Request(
            f"{self.base}/api/screen/command",
            data=json.dumps({"action": "play_myatmos", "filename": "demo_512.myatmos", "playOnHardware": False}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as r:
            res = json.loads(r.read().decode("utf-8"))
            self.assertTrue(res["ok"])
            self.assertEqual(res["screen"]["mode"], "myatmos")
            self.assertEqual(res["screen"]["filename"], "demo_512.myatmos")

        stop_req = urllib.request.Request(
            f"{self.base}/api/screen/command",
            data=json.dumps({"action": "stop"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(stop_req) as r:
            res2 = json.loads(r.read().decode("utf-8"))
            self.assertEqual(res2["screen"]["mode"], "idle")

    def test_api_info_and_cavern_ready(self):
        with urllib.request.urlopen(f"{self.base}/api/info") as r:
            data = json.loads(r.read().decode("utf-8"))
            self.assertTrue(data["cavernReady"])
            self.assertEqual(data["cavernTool"], "CavernizeGUI.exe")
            self.assertIn("videoModes", data)

    def test_library_and_http_range_206(self):
        with urllib.request.urlopen(f"{self.base}/api/library") as r:
            lib = json.loads(r.read().decode("utf-8"))
            self.assertTrue(any(x["filename"] == "demo_512.myatmos" for x in lib))

        req = urllib.request.Request(
            f"{self.base}/media/demo_512.myatmos/stem_height.m4a",
            headers={"Range": "bytes=0-511"},
        )
        with urllib.request.urlopen(req) as r:
            self.assertEqual(r.status, 206)
            self.assertEqual(len(r.read()), 512)
            self.assertTrue(r.headers.get("Content-Range", "").startswith("bytes 0-511/"))

    def test_cinema_devices_and_mics_and_live_loopback(self):
        with urllib.request.urlopen(f"{self.base}/api/cinema/devices") as r:
            data = json.loads(r.read().decode("utf-8"))
            self.assertIn("devices", data)
            self.assertIn("mics", data)
            self.assertGreater(len(data["devices"]), 0)

        with urllib.request.urlopen(f"{self.base}/api/live/status") as r:
            live = json.loads(r.read().decode("utf-8"))
            self.assertIn("devices", live)
            self.assertFalse(live["running"])

    # ---------------- GPU NVENC VIDEO COMPRESSION TESTS ----------------
    def test_nvenc_video_compression_modes_preserve_audio_bit_exact(self):
        with tempfile.TemporaryDirectory(prefix="myatmos_nvenc_test_") as td:
            td_path = Path(td)
            src_mp4 = td_path / "high_bitrate_src.mp4"
            # Generate 2.0s high-bitrate (8 Mbps) H.264 + 5.1 audio clip
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y",
                    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24:duration=2",
                    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
                    "-filter_complex", "[1:a]pan=5.1|FL=c0|FR=c0|FC=c0|LFE=0.2*c0|BL=0.5*c0|BR=0.5*c0[a51]",
                    "-map", "0:v", "-map", "[a51]",
                    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p",
                    "-c:a", "eac3", "-b:a", "384k",
                    str(src_mp4),
                ],
                check=True,
            )

            pkg_copy = td_path / "movie_copy.myatmos"
            converter.convert_file(src_mp4, pkg_copy, video_mode="copy")
            orig_size = pkg_copy.stat().st_size

            def _stem_hashes(zpath: Path) -> dict[str, str]:
                out = {}
                with zipfile.ZipFile(zpath, "r") as zf:
                    for info in zf.infolist():
                        self.assertEqual(info.compress_type, zipfile.ZIP_STORED)
                    for st in ("stem_front.m4a", "stem_center_lfe.m4a", "stem_surround.m4a", "stem_height.m4a"):
                        out[st] = hashlib.sha256(zf.read(st)).hexdigest()
                return out

            orig_hashes = _stem_hashes(pkg_copy)

            # Compress existing .myatmos package with NVENC H.264 compact -> smaller video, 100% identical audio stems!
            pkg_compact = td_path / "movie_compact.myatmos"
            stats = converter.compress_myatmos_package(
                pkg_copy,
                video_mode="h264_compact",
                output_path=pkg_compact,
            )
            self.assertTrue(pkg_compact.is_file())
            self.assertLess(pkg_compact.stat().st_size, orig_size)
            self.assertGreater(stats["savedMB"], 0.0)
            self.assertEqual(_stem_hashes(pkg_compact), orig_hashes)

            # Also verify HEVC NVENC mode works cleanly on RTX 4060 Ti
            pkg_hevc = td_path / "movie_hevc.myatmos"
            converter.convert_file(src_mp4, pkg_hevc, video_mode="hevc_compact")
            self.assertTrue(pkg_hevc.is_file())
            self.assertLess(pkg_hevc.stat().st_size, orig_size)
            self.assertEqual(len(_stem_hashes(pkg_hevc)), 4)

    # ---------------- DSP & CALIBRATION TESTS ----------------
    def test_auto_calibration_with_start_beep_and_lfe(self):
        sr = ce.TARGET_FS
        rec = np.random.normal(0, 0.005, sr * 6).astype(np.float32)
        bt = np.arange(int(0.15 * sr)) / sr
        rec[int(0.2 * sr): int(0.2 * sr) + len(bt)] += 0.9 * np.sin(2 * np.pi * 1000 * bt)
        rec[int(1.0 * sr): int(1.0 * sr) + 150] += 0.9
        up = ce.generate_up_chirp()
        dn = ce.generate_down_chirp()
        rec[int(3.042 * sr): int(3.042 * sr) + len(up)] += up * 0.8
        rec[int(4.000 * sr): int(4.000 * sr) + len(dn)] += dn * 0.4
        lt = np.arange(int(0.3 * sr)) / sr
        rec[int(4.8 * sr): int(4.8 * sr) + len(lt)] += 0.5 * np.sin(2 * np.pi * 60 * lt)

        res = ce.analyze_calibration_array(rec, expected_gap_ms=1000.0)
        self.assertAlmostEqual(res["recommendedDelayMs"], 42.0, delta=0.6)
        self.assertAlmostEqual(res["recommendedGainDb"], 6.0, delta=0.6)
        self.assertIn("Subwoofer LFE", res["info"])

    def test_gdrive_status_and_config_validation(self):
        with urllib.request.urlopen(f"{self.base}/api/gdrive/status", timeout=10) as r:
            self.assertEqual(r.status, 200)
            st = json.loads(r.read().decode("utf-8"))
            self.assertTrue(st["ok"])
            self.assertIn("dir", st)
            self.assertIn("lanUrl", st)

        bad_req = urllib.request.Request(
            f"{self.base}/api/gdrive/config",
            data=json.dumps({"gdriveFolderUrl": "javascript:alert(1)"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(bad_req, timeout=10)
        self.assertEqual(ctx.exception.code, 400)

    def test_installer_safe_path_guard(self):
        sys.path.insert(0, str(ROOT / "installer_builder"))
        import installer_gui as ig

        ok_win, _, _ = ig.validate_safe_install_dir(r"C:\Windows")
        self.assertFalse(ok_win)
        ok_sys32, _, _ = ig.validate_safe_install_dir(r"C:\Windows\System32")
        self.assertFalse(ok_sys32)

        ok_c, safe_c, _ = ig.validate_safe_install_dir(r"C:\\")
        self.assertTrue(ok_c)
        self.assertEqual(safe_c.name, "MyAtmosOS")
        self.assertNotEqual(str(safe_c).upper(), r"C:\MYATMOSOS")

        with tempfile.TemporaryDirectory(prefix="myatmos_guard_test_") as td:
            (Path(td) / "important_user_file.txt").write_text("do not touch", encoding="utf-8")
            ok_dir, safe_dir, _ = ig.validate_safe_install_dir(td)
            self.assertTrue(ok_dir)
            self.assertEqual(safe_dir, Path(td).resolve() / "MyAtmosOS")

    def test_live_upmix_stereo_and_51(self):
        le = lc.LiveCapture512Engine(server.CINEMA_ENGINE)
        for ch in (2, 6):
            inp = np.random.uniform(-0.5, 0.5, (4800, ch)).astype(np.float32)
            p6, p2 = le._upmix_to_512(inp)
            self.assertEqual(p6.shape, (4800, 6))
            self.assertEqual(p2.shape, (4800, 2))
            self.assertLessEqual(float(np.max(np.abs(p6))), 1.0)
            self.assertLessEqual(float(np.max(np.abs(p2))), 1.0)


if __name__ == "__main__":
    unittest.main()
