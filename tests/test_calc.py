from __future__ import annotations

import csv
import io
import json
import math
import statistics
import struct
import sys
import tempfile
import unittest
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_DIR / "scripts"))

import update_data  # noqa: E402


def _read_png_size(path: Path) -> tuple[int, int]:
    raw = path.read_bytes()
    assert raw[:8] == b"\x89PNG\r\n\x1a\n", f"Signature PNG invalide pour {path}"
    width, height = struct.unpack(">II", raw[16:24])
    return width, height


class TestMvrvCalculations(unittest.TestCase):
    def setUp(self) -> None:
        self.records = [
            {
                "date": "2024-01-01",
                "price": 100.0,
                "market_cap": 1000.0,
                "realized_cap": 800.0,
                "supply": 10.0,
            },
            {
                "date": "2024-01-02",
                "price": 120.0,
                "market_cap": 1200.0,
                "realized_cap": 850.0,
                "supply": 10.0,
            },
            {
                "date": "2024-01-03",
                "price": 150.0,
                "market_cap": 1500.0,
                "realized_cap": 900.0,
                "supply": 10.0,
            },
            {
                "date": "2024-01-04",
                "price": 90.0,
                "market_cap": 900.0,
                "realized_cap": 920.0,
                "supply": 10.0,
            },
        ]

    def test_welford_matches_statistics_pstdev(self) -> None:
        mcs = [r["market_cap"] for r in self.records]
        cum_stds, global_std = update_data._welford_stats(mcs)
        for idx in range(len(mcs)):
            expected = statistics.pstdev(mcs[: idx + 1])
            self.assertAlmostEqual(cum_stds[idx], expected, places=9)
        self.assertAlmostEqual(global_std, statistics.pstdev(mcs), places=9)

    def test_compute_mvrv_series_values(self) -> None:
        payload = update_data.compute_mvrv_series(self.records)
        series = payload["series"]
        self.assertEqual(len(series["dates"]), 4)
        self.assertIsNone(series["z_score_cumulative"][0])

        mcs = [r["market_cap"] for r in self.records]
        global_std = statistics.pstdev(mcs)
        for idx, rec in enumerate(self.records):
            expected_mvrv = rec["market_cap"] / rec["realized_cap"]
            expected_rp = rec["realized_cap"] / rec["supply"]
            expected_z_glob = (rec["market_cap"] - rec["realized_cap"]) / global_std
            self.assertAlmostEqual(series["mvrv"][idx], round(expected_mvrv, 4), places=4)
            self.assertAlmostEqual(series["realized_prices"][idx], round(expected_rp, 2), places=2)
            self.assertAlmostEqual(series["z_score_global"][idx], round(expected_z_glob, 4), places=4)
            if idx >= 1:
                std_c = statistics.pstdev(mcs[: idx + 1])
                expected_z_cum = (rec["market_cap"] - rec["realized_cap"]) / std_c
                self.assertAlmostEqual(series["z_score_cumulative"][idx], round(expected_z_cum, 4), places=4)

    def test_filter_invalid_coinmetrics_rows(self) -> None:
        raw_rows = [
            {"time": "2009-01-03T00:00:00Z", "PriceUSD": None, "CapMrktCurUSD": None, "CapMVRVCur": None, "SplyCur": "50"},
            {"time": "2010-07-17T00:00:00Z", "PriceUSD": "0", "CapMrktCurUSD": "0", "CapMVRVCur": "0", "SplyCur": "3400000"},
            {"time": "2010-07-18T00:00:00Z", "PriceUSD": "0.08", "CapMrktCurUSD": "275000", "CapRealUSD": "150000", "SplyCur": "3437500"},
            {"time": "2010-07-19T00:00:00Z", "PriceUSD": "0.09", "CapMrktCurUSD": "300000", "CapMVRVCur": "1.5", "SplyCur": "3440000"},
            {"time": "2010-07-20T00:00:00Z", "PriceUSD": "0.10", "CapMrktCurUSD": "310000", "CapMVRVCur": "0", "SplyCur": "3445000"},
            {"time": "2010-07-21T00:00:00Z", "PriceUSD": "0.10", "CapMrktCurUSD": "310000", "CapMVRVCur": "NaN", "SplyCur": "3445000"},
            {"time": "2010-07-22T00:00:00Z", "PriceUSD": "0.10", "CapMrktCurUSD": "310000", "CapMVRVCur": None, "SplyCur": "3445000"},
            {"time": "2010-07-23T00:00:00Z", "PriceUSD": "NaN", "CapMrktCurUSD": "300000", "CapMVRVCur": "1.5", "SplyCur": "3440000"},
            {"time": "bad", "PriceUSD": "1", "CapMrktCurUSD": "2", "CapMVRVCur": "1.0", "SplyCur": "4"},
        ]
        parsed = update_data.parse_coinmetrics_rows(raw_rows)
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[0]["date"], "2010-07-18")
        self.assertAlmostEqual(parsed[0]["price"], 0.08)
        self.assertAlmostEqual(parsed[0]["realized_cap"], 150000.0)
        self.assertEqual(parsed[1]["date"], "2010-07-19")
        self.assertAlmostEqual(parsed[1]["price"], 0.09)
        self.assertAlmostEqual(parsed[1]["realized_cap"], 200000.0)

    def test_live_point_next_day(self) -> None:
        payload = update_data.compute_mvrv_series(
            self.records,
            live_price=180.0,
            live_source="Coinbase",
            live_fetched_at="2024-01-05T12:00:00Z",
            live_date="2024-01-05",
        )
        live = payload["live"]
        self.assertIsNotNone(live)
        assert live is not None
        self.assertEqual(live["date"], "2024-01-05")
        self.assertEqual(live["reference_date"], "2024-01-04")
        self.assertAlmostEqual(live["market_cap_usd"], 1800.0)
        self.assertAlmostEqual(live["realized_cap_usd"], 920.0)
        self.assertAlmostEqual(live["mvrv"], 1800.0 / 920.0, places=6)

        expected_series = [1000.0, 1200.0, 1500.0, 900.0, 1800.0]
        expected_std = statistics.pstdev(expected_series)
        expected_z = (1800.0 - 920.0) / expected_std
        self.assertAlmostEqual(live["z_score_cumulative"], expected_z, places=6)
        self.assertAlmostEqual(live["z_score_global"], expected_z, places=6)
        self.assertAlmostEqual(live["price_delta_pct_24h"], 100.0, places=6)
        ref_z = payload["latest_closed"]["z_score_cumulative"]
        self.assertAlmostEqual(live["z_score_delta_24h"], expected_z - ref_z, places=6)

    def test_live_point_same_day_replaces_last(self) -> None:
        payload = update_data.compute_mvrv_series(
            self.records,
            live_price=180.0,
            live_source="Kraken",
            live_fetched_at="2024-01-04T18:00:00Z",
            live_date="2024-01-04",
        )
        live = payload["live"]
        self.assertIsNotNone(live)
        assert live is not None
        self.assertEqual(live["reference_date"], "2024-01-03")
        expected_series = [1000.0, 1200.0, 1500.0, 1800.0]
        expected_std = statistics.pstdev(expected_series)
        expected_z = (1800.0 - 920.0) / expected_std
        self.assertAlmostEqual(live["z_score_cumulative"], expected_z, places=6)
        self.assertAlmostEqual(live["price_delta_pct_24h"], 20.0, places=6)

    def test_zone_classification_boundaries(self) -> None:
        self.assertEqual(update_data.classify_zone(-0.5)["id"], "undervalued")
        self.assertEqual(update_data.classify_zone(0.09)["id"], "undervalued")
        self.assertEqual(update_data.classify_zone(0.1)["id"], "accumulation")
        self.assertEqual(update_data.classify_zone(1.49)["id"], "accumulation")
        self.assertEqual(update_data.classify_zone(1.5)["id"], "neutral")
        self.assertEqual(update_data.classify_zone(3.49)["id"], "neutral")
        self.assertEqual(update_data.classify_zone(3.5)["id"], "elevated")
        self.assertEqual(update_data.classify_zone(5.99)["id"], "elevated")
        self.assertEqual(update_data.classify_zone(6.0)["id"], "overheated")
        self.assertEqual(update_data.classify_zone(9.2)["id"], "overheated")
        self.assertEqual(update_data.classify_zone(None)["id"], "unknown")
        self.assertEqual(update_data.classify_zone(math.nan)["id"], "unknown")

    def test_merge_records_dedup_and_sort(self) -> None:
        existing = [
            {"date": "2024-01-02", "price": 2.0, "market_cap": 20.0, "realized_cap": 10.0, "supply": 10.0},
            {"date": "2024-01-01", "price": 1.0, "market_cap": 10.0, "realized_cap": 8.0, "supply": 10.0},
        ]
        incoming = [
            {"date": "2024-01-03", "price": 3.0, "market_cap": 30.0, "realized_cap": 12.0, "supply": 10.0},
            {"date": "2024-01-02", "price": 2.5, "market_cap": 25.0, "realized_cap": 11.0, "supply": 10.0},
        ]
        merged = update_data.merge_records(existing, incoming)
        self.assertEqual([r["date"] for r in merged], ["2024-01-01", "2024-01-02", "2024-01-03"])
        self.assertEqual(merged[1]["price"], 2.5)

    def test_csv_export_format(self) -> None:
        payload = update_data.compute_mvrv_series(
            self.records,
            live_price=130.0,
            live_source="Coinbase",
            live_fetched_at="2024-01-05T10:00:00Z",
            live_date="2024-01-05",
        )
        text = update_data.build_csv(payload)
        reader = list(csv.reader(io.StringIO(text)))
        self.assertEqual(
            reader[0],
            [
                "date",
                "price_usd",
                "market_cap_usd",
                "realized_cap_usd",
                "realized_price_usd",
                "supply_btc",
                "mvrv",
                "mvrv_z_score_cumulative",
                "mvrv_z_score_global",
                "is_live",
            ],
        )
        self.assertEqual(len(reader), 6)  # header + 4 closed + 1 live
        self.assertEqual(reader[1][7], "")
        self.assertEqual(reader[1][9], "false")
        self.assertEqual(reader[-1][0], "2024-01-05")
        self.assertEqual(reader[-1][9], "true")

    def test_offline_static_build(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cache_file = tmp_path / "cache.json"
            out_dir = tmp_path / "out"
            update_data.save_cache(
                cache_file,
                {"source": "test", "updated_at": "2024-01-04T00:00:00Z", "records": self.records},
            )
            payload = update_data.build_static_files(
                cache_path=cache_file,
                output_dir=out_dir,
                interval_hours=2,
                offline_only=True,
            )
            self.assertEqual(payload["meta"]["refresh_interval_hours"], 2)
            self.assertTrue((out_dir / "mvrv.json").is_file())
            self.assertTrue((out_dir / "btc_mvrv_zscore.csv").is_file())
            loaded = json.loads((out_dir / "mvrv.json").read_text(encoding="utf-8"))
            self.assertEqual(loaded["meta"]["record_count"], 4)


class TestPwaAssetsAndSafety(unittest.TestCase):
    def test_manifest_and_icons(self) -> None:
        site_dir = PROJECT_DIR / "site"
        manifest_path = site_dir / "manifest.webmanifest"
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest["display"], "standalone")
        self.assertEqual(manifest["start_url"], "./")
        self.assertEqual(manifest["scope"], "./")
        self.assertTrue(manifest["name"])
        self.assertTrue(manifest["short_name"])

        purposes = set()
        sizes_seen = set()
        for icon in manifest["icons"]:
            rel = icon["src"].lstrip("./")
            icon_path = site_dir / rel
            self.assertTrue(icon_path.is_file(), f"Icône manquante : {icon_path}")
            w, h = _read_png_size(icon_path)
            expected_w, expected_h = map(int, icon["sizes"].split("x"))
            self.assertEqual((w, h), (expected_w, expected_h))
            sizes_seen.add(icon["sizes"])
            purposes.add(icon.get("purpose", "any"))

        self.assertIn("192x192", sizes_seen)
        self.assertIn("512x512", sizes_seen)
        self.assertIn("maskable", purposes)

        apple_icon = site_dir / "icons" / "apple-touch-icon.png"
        self.assertTrue(apple_icon.is_file())
        self.assertEqual(_read_png_size(apple_icon), (180, 180))

    def test_relative_paths_and_no_external_api_calls_in_client(self) -> None:
        site_dir = PROJECT_DIR / "site"
        # L'API on-chain lourde reste strictement réservée au robot GitHub Actions
        forbidden_client_apis = (
            "coinmetrics.io",
            "coingecko.com",
            "binance.com",
        )
        for filename in ("index.html", "app.js", "manifest.webmanifest", "sw.js"):
            content = (site_dir / filename).read_text(encoding="utf-8")
            self.assertNotIn('"/static/', content, filename)
            self.assertNotIn('"/api/', content, filename)
            self.assertNotIn("'/static/", content, filename)
            self.assertNotIn("'/api/", content, filename)

        app_js = (site_dir / "app.js").read_text(encoding="utf-8")
        for host in forbidden_client_apis:
            self.assertNotIn(host, app_js, f"Appel API externe interdit côté client : {host}")

        # Polling prix BTC direct (10 s) avec pause automatique en arrière-plan
        self.assertIn("api.coinbase.com", app_js)
        self.assertIn("api.kraken.com", app_js)
        self.assertIn("LIVE_POLL_BASE_MS", app_js)
        self.assertIn("visibilityState", app_js)

    def test_anti_indexing_enabled(self) -> None:
        site_dir = PROJECT_DIR / "site"
        robots_txt = (site_dir / "robots.txt").read_text(encoding="utf-8")
        self.assertIn("User-agent: *", robots_txt)
        self.assertIn("Disallow: /", robots_txt)
        index_html = (site_dir / "index.html").read_text(encoding="utf-8")
        self.assertIn('name="robots" content="noindex, nofollow, noarchive"', index_html)

    def test_friendly_zscore_controls_present(self) -> None:
        index_html = (PROJECT_DIR / "site" / "index.html").read_text(encoding="utf-8")
        for token in (
            'id="cycle-gauge"',
            'id="focus-zscore-btn"',
            'data-yscale="auto"',
            'data-yscale="low"',
            'data-yscale="cycles"',
            'data-yscale="full"',
            'id="zoom-in-btn"',
            'id="zoom-out-btn"',
            'id="reset-zoom-btn"',
            'id="rangeslider-toggle"',
            'data-range="30"',
            'data-dragmode="inspect"',
            'data-dragmode="zoom"',
            'data-dragmode="pan"',
            'id="crosshair-readout"',
        ):
            self.assertIn(token, index_html, f"Contrôle manquant dans index.html : {token}")
        app_js = (PROJECT_DIR / "site" / "app.js").read_text(encoding="utf-8")
        self.assertIn("scrollZoom: true", app_js)
        self.assertNotIn("showspikes: !isMobile", app_js)
        self.assertIn("crosshair-overlay", app_js)
        self.assertIn("plotly_hover", app_js)
        self.assertIn("touchstart", app_js)
        self.assertIn("touchmove", app_js)
        self.assertIn("controllerchange", app_js)


if __name__ == "__main__":
    unittest.main()
