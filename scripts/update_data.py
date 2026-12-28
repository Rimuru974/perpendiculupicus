#!/usr/bin/env python3
"""Générateur statique de données Bitcoin MVRV Z-Score (100% stdlib Python 3.9+).

Conçu pour tourner en tâche planifiée (GitHub Actions toutes les 2 heures) ou en local :
- Historique on-chain quotidien (PriceUSD, CapMrktCurUSD, CapMVRVCur, SplyCur)
  via l'API gratuite Coin Metrics Community (Realized Cap = CapMrktCurUSD / CapMVRVCur).
- Cache disque incrémental (data/cache.json) avec écriture atomique.
- Prix spot BTC en direct via une chaîne de secours (Coinbase -> Kraken -> CoinGecko -> Binance).
- Calcul du MVRV Z-Score avec écart-type cumulatif (algorithme de Welford, ddof=0) et global.
- Génération atomique de `mvrv.json` (compact) et `btc_mvrv_zscore.csv` pour hébergement statique.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CACHE_PATH = BASE_DIR / "data" / "cache.json"
DEFAULT_OUTPUT_DIR = BASE_DIR / "site" / "data"
DEFAULT_INTERVAL_HOURS = 2

COINMETRICS_URL = "https://community-api.coinmetrics.io/v4/timeseries/asset-metrics"
USER_AGENT = "btc-mvrv-zscore-static/1.0"
MAX_PAGES = 20
CACHE_REFRESH_AGE_SECONDS = 6 * 3600
SPOT_TTL_SECONDS = 60

_spot_lock = threading.Lock()
_spot_cache: Dict[str, Any] = {
    "price": None,
    "source": None,
    "fetched_at": None,
    "timestamp": 0.0,
}

_history_lock = threading.Lock()


def _http_get_json(url: str, timeout: int = 25) -> Any:
    """Effectue un GET HTTP JSON sans contourner la vérification TLS."""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
    return json.loads(raw.decode("utf-8"))


def _parse_positive_float(value: Any) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or num <= 0.0:
        return None
    return num


def _iso_now_utc() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _parse_iso_utc(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value:
        return None
    normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _atomic_write_text(target: Path, content: str) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target.with_suffix(target.suffix + ".tmp")
    tmp_path.write_text(content, encoding="utf-8")
    os.replace(tmp_path, target)


def parse_coinmetrics_rows(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Filtre et normalise les lignes brutes Coin Metrics."""
    parsed: List[Dict[str, Any]] = []
    for row in rows:
        raw_time = row.get("time")
        if not isinstance(raw_time, str) or len(raw_time) < 10:
            continue
        price = _parse_positive_float(row.get("PriceUSD"))
        market_cap = _parse_positive_float(row.get("CapMrktCurUSD"))
        supply = _parse_positive_float(row.get("SplyCur"))
        realized_cap = _parse_positive_float(row.get("CapRealUSD"))
        if realized_cap is None and market_cap is not None:
            mvrv_cur = _parse_positive_float(row.get("CapMVRVCur"))
            if mvrv_cur is not None:
                realized_cap = market_cap / mvrv_cur
        if price is None or market_cap is None or realized_cap is None or supply is None:
            continue
        parsed.append(
            {
                "date": raw_time[:10],
                "price": price,
                "market_cap": market_cap,
                "realized_cap": realized_cap,
                "supply": supply,
            }
        )
    return parsed


def parse_coinmetrics_rows_from_records(records: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Valide une liste d'enregistrements déjà normalisés."""
    cleaned: List[Dict[str, Any]] = []
    for rec in records:
        if not isinstance(rec, dict):
            continue
        date_val = rec.get("date")
        if not isinstance(date_val, str) or len(date_val) < 10:
            continue
        price = _parse_positive_float(rec.get("price"))
        mc = _parse_positive_float(rec.get("market_cap"))
        rc = _parse_positive_float(rec.get("realized_cap"))
        supply = _parse_positive_float(rec.get("supply"))
        if price is None or mc is None or rc is None or supply is None:
            continue
        cleaned.append(
            {
                "date": date_val[:10],
                "price": price,
                "market_cap": mc,
                "realized_cap": rc,
                "supply": supply,
            }
        )
    return cleaned


def merge_records(existing: List[Dict[str, Any]], incoming: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Fusionne deux listes d'enregistrements par date (incoming prioritaire), triée croissant."""
    by_date: Dict[str, Dict[str, Any]] = {}
    for item in existing:
        if isinstance(item, dict) and isinstance(item.get("date"), str):
            by_date[item["date"]] = item
    for item in incoming:
        if isinstance(item, dict) and isinstance(item.get("date"), str):
            by_date[item["date"]] = item
    return [by_date[d] for d in sorted(by_date.keys())]


def fetch_coinmetrics_history(start_time: Optional[str] = None) -> List[Dict[str, Any]]:
    """Récupère l'historique quotidien BTC via Coin Metrics Community API avec pagination."""
    params: Dict[str, str] = {
        "assets": "btc",
        "metrics": "PriceUSD,CapMrktCurUSD,CapMVRVCur,SplyCur",
        "frequency": "1d",
        "page_size": "10000",
    }
    if start_time:
        params["start_time"] = start_time

    next_url: Optional[str] = f"{COINMETRICS_URL}?{urllib.parse.urlencode(params)}"
    all_rows: List[Dict[str, Any]] = []
    pages = 0

    while next_url and pages < MAX_PAGES:
        payload = _http_get_json(next_url, timeout=25)
        if not isinstance(payload, dict):
            raise ValueError("Réponse Coin Metrics inattendue (objet JSON attendu).")
        batch = payload.get("data")
        if not isinstance(batch, list):
            raise ValueError("Réponse Coin Metrics invalide (champ 'data' manquant).")
        all_rows.extend(batch)
        next_candidate = payload.get("next_page_url")
        next_url = next_candidate if isinstance(next_candidate, str) and next_candidate else None
        pages += 1

    return merge_records([], parse_coinmetrics_rows(all_rows))


def load_cache(cache_path: Path = DEFAULT_CACHE_PATH) -> Optional[Dict[str, Any]]:
    """Charge le cache JSON depuis le disque s'il existe et est valide."""
    if not cache_path.exists():
        return None
    try:
        data = json.loads(cache_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("records"), list):
            return data
    except (OSError, json.JSONDecodeError):
        return None
    return None


def save_cache(cache_path: Path, payload: Dict[str, Any]) -> None:
    """Écrit le cache JSON de manière atomique."""
    _atomic_write_text(cache_path, json.dumps(payload, ensure_ascii=False, separators=(",", ":")))


def get_history(
    cache_path: Path = DEFAULT_CACHE_PATH,
    force: bool = False,
    offline_only: bool = False,
) -> Tuple[List[Dict[str, Any]], str, Optional[str]]:
    """Retourne (records, fetched_at_iso, warning_fr)."""
    with _history_lock:
        cache = load_cache(cache_path)
        now_utc = datetime.now(timezone.utc)
        today_str = now_utc.strftime("%Y-%m-%d")
        yesterday_str = (now_utc - timedelta(days=1)).strftime("%Y-%m-%d")

        if offline_only:
            if cache is None or not cache.get("records"):
                raise RuntimeError("Mode hors-ligne demandé mais aucun cache local trouvé.")
            return cache["records"], str(cache.get("updated_at") or _iso_now_utc()), None

        if cache is None or not cache.get("records"):
            records = fetch_coinmetrics_history()
            if not records:
                raise RuntimeError("Coin Metrics n'a retourné aucune donnée BTC valide.")
            fetched_at = _iso_now_utc()
            save_cache(
                cache_path,
                {
                    "source": "Coin Metrics Community API",
                    "updated_at": fetched_at,
                    "records": records,
                },
            )
            return records, fetched_at, None

        existing_records: List[Dict[str, Any]] = cache["records"]
        updated_at_str = str(cache.get("updated_at") or _iso_now_utc())
        updated_at_dt = _parse_iso_utc(updated_at_str)
        cache_age = (now_utc - updated_at_dt).total_seconds() if updated_at_dt else float("inf")
        last_date = existing_records[-1]["date"]

        should_refresh = (
            force
            or (last_date < yesterday_str)
            or (cache_age > CACHE_REFRESH_AGE_SECONDS and last_date < today_str)
        )

        if not should_refresh:
            return existing_records, updated_at_str, None

        try:
            last_dt = datetime.strptime(last_date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
            start_time = (last_dt - timedelta(days=3)).strftime("%Y-%m-%d")
            incoming = fetch_coinmetrics_history(start_time=start_time)
            if not incoming:
                raise ValueError("réponse incrémentale vide")
            merged = merge_records(existing_records, incoming)
            fetched_at = _iso_now_utc()
            save_cache(
                cache_path,
                {
                    "source": "Coin Metrics Community API",
                    "updated_at": fetched_at,
                    "records": merged,
                },
            )
            return merged, fetched_at, None
        except Exception as exc:
            warning = (
                f"Actualisation Coin Metrics impossible ({exc}). "
                f"Conservation de l'historique en cache jusqu'au {last_date}."
            )
            return existing_records, updated_at_str, warning


def _parse_coinbase(payload: Any) -> float:
    return float(payload["data"]["amount"])


def _parse_kraken(payload: Any) -> float:
    result = payload["result"]
    first_pair = next(iter(result.values()))
    return float(first_pair["c"][0])


def _parse_coingecko(payload: Any) -> float:
    return float(payload["bitcoin"]["usd"])


def _parse_binance(payload: Any) -> float:
    return float(payload["price"])


SPOT_PROVIDERS: List[Tuple[str, str, Callable[[Any], float]]] = [
    ("Coinbase", "https://api.coinbase.com/v2/prices/BTC-USD/spot", _parse_coinbase),
    ("Kraken", "https://api.kraken.com/0/public/Ticker?pair=XBTUSD", _parse_kraken),
    (
        "CoinGecko",
        "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd",
        _parse_coingecko,
    ),
    ("Binance", "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT", _parse_binance),
]


def fetch_live_spot_price(force: bool = False) -> Tuple[Optional[float], Optional[str], Optional[str]]:
    """Récupère le prix spot BTC/USD avec cache mémoire TTL 60s et chaîne de secours."""
    now_ts = time.monotonic()
    with _spot_lock:
        if (
            not force
            and _spot_cache["price"] is not None
            and (now_ts - float(_spot_cache["timestamp"])) < SPOT_TTL_SECONDS
        ):
            return (
                _spot_cache["price"],
                _spot_cache["source"],
                _spot_cache["fetched_at"],
            )

    for source_name, url, parser in SPOT_PROVIDERS:
        try:
            payload = _http_get_json(url, timeout=10)
            price = _parse_positive_float(parser(payload))
            if price is not None:
                fetched_at = _iso_now_utc()
                with _spot_lock:
                    _spot_cache["price"] = price
                    _spot_cache["source"] = source_name
                    _spot_cache["fetched_at"] = fetched_at
                    _spot_cache["timestamp"] = time.monotonic()
                return price, source_name, fetched_at
        except Exception:
            continue

    return None, None, None


def classify_zone(z_score: Optional[float]) -> Dict[str, str]:
    """Classifie la zone de valorisation selon le MVRV Z-Score."""
    if z_score is None or not math.isfinite(z_score):
        return {"id": "unknown", "label": "Indisponible", "color": "#94a3b8"}
    if z_score < 0.1:
        return {"id": "undervalued", "label": "Zone verte • Sous-évalué", "color": "#22c55e"}
    if z_score < 1.5:
        return {"id": "accumulation", "label": "Accumulation", "color": "#84cc16"}
    if z_score < 3.5:
        return {"id": "neutral", "label": "Neutre / Expansion", "color": "#eab308"}
    if z_score < 6.0:
        return {"id": "elevated", "label": "Zone haute / Euphorie", "color": "#f97316"}
    return {"id": "overheated", "label": "Zone rouge • Surchauffe", "color": "#ef4444"}


def _welford_stats(values: List[float]) -> Tuple[List[float], float]:
    """Retourne (écarts-types cumulés population ddof=0, écart-type global ddof=0)."""
    count = 0
    mean = 0.0
    m2 = 0.0
    cum_stds: List[float] = []
    for val in values:
        count += 1
        delta = val - mean
        mean += delta / count
        delta2 = val - mean
        m2 += delta * delta2
        variance = m2 / count if count > 0 else 0.0
        cum_stds.append(math.sqrt(max(variance, 0.0)))
    global_std = cum_stds[-1] if cum_stds else 0.0
    return cum_stds, global_std


def _population_std(values: List[float]) -> float:
    if not values:
        return 0.0
    _, std = _welford_stats(values)
    return std


def compute_mvrv_series(
    records: List[Dict[str, Any]],
    live_price: Optional[float] = None,
    live_source: Optional[str] = None,
    live_fetched_at: Optional[str] = None,
    live_date: Optional[str] = None,
) -> Dict[str, Any]:
    """Calcule l'historique complet MVRV Z-Score et le point temps réel."""
    cleaned = merge_records([], parse_coinmetrics_rows_from_records(records))
    if not cleaned:
        raise ValueError("Aucune donnée valide disponible pour calculer le MVRV Z-Score.")

    market_caps = [r["market_cap"] for r in cleaned]
    std_cum_list, std_global = _welford_stats(market_caps)

    dates: List[str] = []
    prices: List[float] = []
    realized_caps: List[float] = []
    realized_prices: List[float] = []
    supplies: List[float] = []
    mvrv_list: List[float] = []
    z_cum_list: List[Optional[float]] = []
    z_glob_list: List[Optional[float]] = []

    rows_enriched: List[Dict[str, Any]] = []
    for idx, rec in enumerate(cleaned):
        mc = rec["market_cap"]
        rc = rec["realized_cap"]
        supply = rec["supply"]
        price = rec["price"]
        mvrv = mc / rc
        realized_price = rc / supply
        std_c = std_cum_list[idx]

        z_cum: Optional[float] = None
        if idx >= 1 and std_c > 0.0:
            z_cum = (mc - rc) / std_c

        z_glob: Optional[float] = (mc - rc) / std_global if std_global > 0.0 else None

        dates.append(rec["date"])
        prices.append(round(price, 2))
        realized_caps.append(round(rc, 2))
        realized_prices.append(round(realized_price, 2))
        supplies.append(round(supply, 4))
        mvrv_list.append(round(mvrv, 4))
        z_cum_list.append(round(z_cum, 4) if z_cum is not None else None)
        z_glob_list.append(round(z_glob, 4) if z_glob is not None else None)

        rows_enriched.append(
            {
                "date": rec["date"],
                "price_usd": price,
                "market_cap_usd": mc,
                "realized_cap_usd": rc,
                "realized_price_usd": realized_price,
                "supply_btc": supply,
                "mvrv": mvrv,
                "std_cumulative": std_c,
                "std_global": std_global,
                "z_score_cumulative": z_cum,
                "z_score_global": z_glob,
                "zone": classify_zone(z_cum),
                "is_live": False,
            }
        )

    latest_closed = rows_enriched[-1]

    live_payload: Optional[Dict[str, Any]] = None
    live_price_val = _parse_positive_float(live_price)
    if live_price_val is not None:
        effective_live_date = live_date or datetime.now(timezone.utc).strftime("%Y-%m-%d")
        last_rec = cleaned[-1]
        live_supply = last_rec["supply"]
        live_rc = last_rec["realized_cap"]
        live_mc = live_price_val * live_supply
        live_mvrv = live_mc / live_rc
        live_rp = live_rc / live_supply

        if effective_live_date > last_rec["date"]:
            live_mc_series = market_caps + [live_mc]
            ref_row: Optional[Dict[str, Any]] = latest_closed
        else:
            live_mc_series = market_caps[:-1] + [live_mc]
            ref_row = rows_enriched[-2] if len(rows_enriched) >= 2 else None

        live_std_cum = _population_std(live_mc_series)
        live_std_global = live_std_cum
        live_z_cum = (
            (live_mc - live_rc) / live_std_cum
            if live_std_cum > 0.0 and len(live_mc_series) >= 2
            else None
        )
        live_z_glob = (live_mc - live_rc) / live_std_global if live_std_global > 0.0 else None

        z_delta_24h: Optional[float] = None
        price_delta_pct_24h: Optional[float] = None
        ref_date: Optional[str] = None
        if ref_row is not None:
            ref_date = ref_row["date"]
            if live_z_cum is not None and ref_row["z_score_cumulative"] is not None:
                z_delta_24h = live_z_cum - ref_row["z_score_cumulative"]
            if ref_row["price_usd"] > 0.0:
                price_delta_pct_24h = ((live_price_val - ref_row["price_usd"]) / ref_row["price_usd"]) * 100.0

        live_payload = {
            "date": effective_live_date,
            "price_usd": live_price_val,
            "market_cap_usd": live_mc,
            "realized_cap_usd": live_rc,
            "realized_price_usd": live_rp,
            "supply_btc": live_supply,
            "mvrv": live_mvrv,
            "std_cumulative": live_std_cum,
            "std_global": live_std_global,
            "z_score_cumulative": live_z_cum,
            "z_score_global": live_z_glob,
            "zone": classify_zone(live_z_cum),
            "z_score_delta_24h": z_delta_24h,
            "price_delta_pct_24h": price_delta_pct_24h,
            "reference_date": ref_date,
            "source": live_source or "Inconnue",
            "fetched_at": live_fetched_at or _iso_now_utc(),
            "realized_cap_date": last_rec["date"],
            "is_live": True,
        }

    recent_table = [
        {
            "date": r["date"],
            "price_usd": r["price_usd"],
            "market_cap_usd": r["market_cap_usd"],
            "realized_cap_usd": r["realized_cap_usd"],
            "realized_price_usd": r["realized_price_usd"],
            "mvrv": r["mvrv"],
            "z_score_cumulative": r["z_score_cumulative"],
            "z_score_global": r["z_score_global"],
            "zone": r["zone"],
            "is_live": False,
        }
        for r in reversed(rows_enriched[-14:])
    ]

    valid_z = [z for z in z_cum_list if z is not None]
    return {
        "meta": {
            "history_start": dates[0],
            "history_end": dates[-1],
            "record_count": len(dates),
            "history_source": "Coin Metrics Community API",
            "live_source": live_payload["source"] if live_payload else None,
            "live_fetched_at": live_payload["fetched_at"] if live_payload else None,
            "std_global_usd": std_global,
            "z_score_min_hist": min(valid_z) if valid_z else None,
            "z_score_max_hist": max(valid_z) if valid_z else None,
            "warning": None,
        },
        "latest_closed": latest_closed,
        "live": live_payload,
        "recent_table": recent_table,
        "series": {
            "dates": dates,
            "prices": prices,
            "market_caps": [round(v, 2) for v in market_caps],
            "realized_caps": realized_caps,
            "realized_prices": realized_prices,
            "supplies": supplies,
            "mvrv": mvrv_list,
            "z_score_cumulative": z_cum_list,
            "z_score_global": z_glob_list,
            "std_cumulative": [round(v, 2) for v in std_cum_list],
        },
    }


def build_csv(payload: Dict[str, Any]) -> str:
    """Sérialise les données historiques (et le point live s'il est présent) au format CSV."""
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(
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
        ]
    )

    series = payload["series"]
    count = len(series["dates"])
    for idx in range(count):
        z_cum = series["z_score_cumulative"][idx]
        z_glob = series["z_score_global"][idx]
        writer.writerow(
            [
                series["dates"][idx],
                f"{series['prices'][idx]:.2f}",
                f"{series['market_caps'][idx]:.2f}",
                f"{series['realized_caps'][idx]:.2f}",
                f"{series['realized_prices'][idx]:.2f}",
                f"{series['supplies'][idx]:.4f}",
                f"{series['mvrv'][idx]:.4f}",
                f"{z_cum:.4f}" if z_cum is not None else "",
                f"{z_glob:.4f}" if z_glob is not None else "",
                "false",
            ]
        )

    live = payload.get("live")
    if isinstance(live, dict):
        z_cum = live.get("z_score_cumulative")
        z_glob = live.get("z_score_global")
        writer.writerow(
            [
                live["date"],
                f"{live['price_usd']:.2f}",
                f"{live['market_cap_usd']:.2f}",
                f"{live['realized_cap_usd']:.2f}",
                f"{live['realized_price_usd']:.2f}",
                f"{live['supply_btc']:.4f}",
                f"{live['mvrv']:.4f}",
                f"{z_cum:.4f}" if z_cum is not None else "",
                f"{z_glob:.4f}" if z_glob is not None else "",
                "true",
            ]
        )

    return output.getvalue()


def build_data_payload(
    cache_path: Path = DEFAULT_CACHE_PATH,
    force: bool = False,
    offline_only: bool = False,
    interval_hours: int = DEFAULT_INTERVAL_HOURS,
) -> Dict[str, Any]:
    """Orchestre la récupération historique, le prix spot et le calcul complet."""
    records, history_updated_at, warning = get_history(
        cache_path=cache_path,
        force=force,
        offline_only=offline_only,
    )
    if offline_only:
        live_price, live_source, live_fetched_at = None, None, None
    else:
        live_price, live_source, live_fetched_at = fetch_live_spot_price(force=force)

    payload = compute_mvrv_series(
        records,
        live_price=live_price,
        live_source=live_source,
        live_fetched_at=live_fetched_at,
    )

    now_utc = datetime.now(timezone.utc).replace(microsecond=0)
    generated_at = now_utc.isoformat().replace("+00:00", "Z")
    next_update_at = (now_utc + timedelta(hours=max(interval_hours, 1))).isoformat().replace("+00:00", "Z")

    payload["meta"]["history_updated_at"] = history_updated_at
    payload["meta"]["generated_at"] = generated_at
    payload["meta"]["refresh_interval_hours"] = interval_hours
    payload["meta"]["next_scheduled_update_at"] = next_update_at

    warnings: List[str] = []
    if warning:
        warnings.append(warning)
    if not offline_only and live_price is None:
        warnings.append(
            "Prix spot BTC temporairement indisponible lors de la dernière génération : "
            "affichage de la dernière clôture quotidienne."
        )
    payload["meta"]["warning"] = " | ".join(warnings) if warnings else None
    return payload


def build_static_files(
    cache_path: Path = DEFAULT_CACHE_PATH,
    output_dir: Path = DEFAULT_OUTPUT_DIR,
    interval_hours: int = DEFAULT_INTERVAL_HOURS,
    force: bool = False,
    offline_only: bool = False,
) -> Dict[str, Any]:
    """Génère atomiquement `mvrv.json` et `btc_mvrv_zscore.csv` dans `output_dir`."""
    payload = build_data_payload(
        cache_path=cache_path,
        force=force,
        offline_only=offline_only,
        interval_hours=interval_hours,
    )
    json_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    csv_text = build_csv(payload)

    _atomic_write_text(output_dir / "mvrv.json", json_text)
    _atomic_write_text(output_dir / "btc_mvrv_zscore.csv", csv_text)
    return payload


def format_summary_fr(payload: Dict[str, Any], output_dir: Optional[Path] = None) -> str:
    meta = payload["meta"]
    closed = payload["latest_closed"]
    live = payload.get("live")
    lines = [
        "=== Bitcoin MVRV Z-Score — Génération statique ===",
        f"Historique Coin Metrics : {meta['history_start']} -> {meta['history_end']} ({meta['record_count']} jours)",
        f"Dernière clôture ({closed['date']}) : prix ${closed['price_usd']:,.2f} | "
        f"Realized Price ${closed['realized_price_usd']:,.2f} | "
        f"MVRV {closed['mvrv']:.2f}x | "
        f"Z-Score (cum.) {closed['z_score_cumulative']:.4f} | "
        f"Z-Score (glob.) {closed['z_score_global']:.4f}",
    ]
    if live:
        lines.append(
            f"Point spot ({live['source']}, {live['date']}) : prix ${live['price_usd']:,.2f} | "
            f"Market Cap ${live['market_cap_usd'] / 1e9:,.1f} Md | "
            f"Realized Cap ${live['realized_cap_usd'] / 1e9:,.1f} Md | "
            f"MVRV {live['mvrv']:.2f}x | "
            f"Z-Score (cum.) {live['z_score_cumulative']:.4f} | "
            f"Zone : {live['zone']['label']}"
        )
    else:
        lines.append("Point spot : non inclus (dernière clôture utilisée).")
    if output_dir is not None:
        json_size = (output_dir / "mvrv.json").stat().st_size / 1024.0
        csv_size = (output_dir / "btc_mvrv_zscore.csv").stat().st_size / 1024.0
        lines.append(
            f"Fichiers écrits : {output_dir / 'mvrv.json'} ({json_size:.1f} Ko) | "
            f"{output_dir / 'btc_mvrv_zscore.csv'} ({csv_size:.1f} Ko)"
        )
    if meta.get("warning"):
        lines.append(f"Avertissement : {meta['warning']}")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Met à jour les fichiers statiques MVRV Z-Score")
    parser.add_argument(
        "--cache-path",
        type=Path,
        default=DEFAULT_CACHE_PATH,
        help="Chemin du cache incrémental Coin Metrics (défaut: data/cache.json)",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help="Dossier de sortie pour mvrv.json et btc_mvrv_zscore.csv (défaut: site/data)",
    )
    parser.add_argument(
        "--interval-hours",
        type=int,
        default=DEFAULT_INTERVAL_HOURS,
        help="Fréquence planifiée de rafraîchissement en heures (défaut: 2)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Force une vérification incrémentale Coin Metrics et un nouveau prix spot",
    )
    parser.add_argument(
        "--offline-only",
        action="store_true",
        help="Régénère les fichiers uniquement à partir du cache disque existant (sans réseau)",
    )
    args = parser.parse_args()

    payload = build_static_files(
        cache_path=args.cache_path,
        output_dir=args.output_dir,
        interval_hours=args.interval_hours,
        force=args.force,
        offline_only=args.offline_only,
    )
    print(format_summary_fr(payload, output_dir=args.output_dir))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
