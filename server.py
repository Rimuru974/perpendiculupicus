#!/usr/bin/env python3
"""Serveur local d'aperçu pour la PWA statique Bitcoin MVRV Z-Score.

Réutilise directement la logique de `scripts/update_data.py` et sert le dossier `site/`
(exactement les mêmes fichiers que ceux déployés sur GitHub Pages).
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
import threading
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional

BASE_DIR = Path(__file__).resolve().parent
SITE_DIR = BASE_DIR / "site"
DATA_DIR = BASE_DIR / "data"
CACHE_PATH = DATA_DIR / "cache.json"
STATIC_DATA_DIR = SITE_DIR / "data"

sys.path.insert(0, str(BASE_DIR / "scripts"))
import update_data  # noqa: E402

# Enregistrer le type MIME standard des Web App Manifests
mimetypes.add_type("application/manifest+json", ".webmanifest")


class StaticPwaHandler(BaseHTTPRequestHandler):
    site_dir: Path = SITE_DIR

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _send_bytes(
        self,
        content: bytes,
        status: int,
        content_type: str,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for key, val in extra_headers.items():
                self.send_header(key, val)
        self.end_headers()
        self.wfile.write(content)

    def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._send_bytes(body, status, "application/json; charset=utf-8")

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self._send_json({"status": "ok"})
            return

        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        if rel.endswith("/"):
            rel += "index.html"
        self._serve_file(rel)

    def _serve_file(self, rel_name: str) -> None:
        base = self.site_dir.resolve()
        candidate = (base / rel_name).resolve()
        try:
            candidate.relative_to(base)
        except ValueError:
            self._send_json({"error": "Accès interdit."}, status=HTTPStatus.FORBIDDEN)
            return

        if not candidate.is_file():
            self._send_json({"error": "Ressource introuvable."}, status=HTTPStatus.NOT_FOUND)
            return

        suffix = candidate.suffix.lower()
        if suffix == ".webmanifest":
            mime_type = "application/manifest+json; charset=utf-8"
        elif suffix == ".js":
            mime_type = "application/javascript; charset=utf-8"
        elif suffix == ".css":
            mime_type = "text/css; charset=utf-8"
        elif suffix == ".json":
            mime_type = "application/json; charset=utf-8"
        elif suffix == ".csv":
            mime_type = "text/csv; charset=utf-8"
        else:
            guessed, _ = mimetypes.guess_type(str(candidate))
            mime_type = guessed or "application/octet-stream"
            if mime_type.startswith("text/"):
                mime_type = f"{mime_type}; charset=utf-8"

        extra_headers: Dict[str, str] = {}
        if suffix == ".csv":
            extra_headers["Content-Disposition"] = f'attachment; filename="{candidate.name}"'
        if candidate.name == "sw.js":
            extra_headers["Service-Worker-Allowed"] = "./"

        self._send_bytes(candidate.read_bytes(), HTTPStatus.OK, mime_type, extra_headers=extra_headers)


def create_server(host: str = "127.0.0.1", port: int = 8765, site_dir: Path = SITE_DIR) -> ThreadingHTTPServer:
    handler_cls = type("ConfiguredStaticPwaHandler", (StaticPwaHandler,), {"site_dir": site_dir})
    return ThreadingHTTPServer((host, port), handler_cls)


def main() -> int:
    default_port = int(os.environ.get("PORT", "8765"))
    parser = argparse.ArgumentParser(description="Aperçu local de la PWA Bitcoin MVRV Z-Score")
    parser.add_argument("--host", default="127.0.0.1", help="Adresse d'écoute (défaut: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=default_port, help="Port HTTP (défaut: 8765)")
    parser.add_argument(
        "--fetch-only",
        action="store_true",
        help="Actualise data/cache.json et régénère site/data/mvrv.json + CSV sans lancer le serveur",
    )
    parser.add_argument(
        "--open",
        action="store_true",
        help="Ouvre automatiquement le navigateur sur la PWA locale",
    )
    args = parser.parse_args()

    if args.fetch_only:
        payload = update_data.build_static_files(
            cache_path=CACHE_PATH,
            output_dir=STATIC_DATA_DIR,
            interval_hours=update_data.DEFAULT_INTERVAL_HOURS,
        )
        print(update_data.format_summary_fr(payload, output_dir=STATIC_DATA_DIR))
        return 0

    if not (STATIC_DATA_DIR / "mvrv.json").exists():
        print("Données statiques absentes : génération initiale...")
        update_data.build_static_files(
            cache_path=CACHE_PATH,
            output_dir=STATIC_DATA_DIR,
            interval_hours=update_data.DEFAULT_INTERVAL_HOURS,
        )

    server = create_server(host=args.host, port=args.port, site_dir=SITE_DIR)
    url = f"http://{args.host}:{server.server_port}"
    print(f"PWA locale Bitcoin MVRV Z-Score démarrée sur {url}")
    print("Appuyez sur Ctrl+C pour arrêter le serveur.")

    if args.open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt du serveur...")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
