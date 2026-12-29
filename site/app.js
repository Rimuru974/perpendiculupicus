(() => {
  "use strict";

  const APP_VERSION = "v7";
  const DATA_URL = "./data/mvrv.json";

  const ZONE_PALETTE_LIGHT = {
    undervalued: { text: "#0F766E", bg: "rgba(15, 118, 110, 0.12)", border: "rgba(15, 118, 110, 0.35)" },
    accumulation: { text: "#3F6212", bg: "rgba(101, 163, 13, 0.12)", border: "rgba(101, 163, 13, 0.35)" },
    neutral: { text: "#A16207", bg: "rgba(202, 138, 4, 0.12)", border: "rgba(202, 138, 4, 0.35)" },
    elevated: { text: "#C2410C", bg: "rgba(234, 88, 12, 0.12)", border: "rgba(234, 88, 12, 0.35)" },
    overheated: { text: "#B91C1C", bg: "rgba(220, 38, 38, 0.11)", border: "rgba(220, 38, 38, 0.35)" },
    unknown: { text: "#3A5475", bg: "#EFF4F9", border: "#DCE6F0" },
  };

  const ZONE_PALETTE_DARK = {
    undervalued: { text: "#5EEAD4", bg: "rgba(28, 163, 168, 0.22)", border: "rgba(94, 234, 212, 0.55)" },
    accumulation: { text: "#BEF264", bg: "rgba(132, 204, 22, 0.20)", border: "rgba(190, 242, 100, 0.50)" },
    neutral: { text: "#FDE047", bg: "rgba(234, 179, 8, 0.20)", border: "rgba(253, 224, 71, 0.50)" },
    elevated: { text: "#FDBA74", bg: "rgba(249, 115, 22, 0.22)", border: "rgba(253, 186, 116, 0.55)" },
    overheated: { text: "#FCA5A5", bg: "rgba(239, 68, 68, 0.22)", border: "rgba(252, 165, 165, 0.55)" },
    unknown: { text: "#DCE6F0", bg: "rgba(220, 230, 240, 0.15)", border: "rgba(220, 230, 240, 0.40)" },
  };

  function getZoneStyle(zoneId, surface = "light") {
    const table = surface === "dark" ? ZONE_PALETTE_DARK : ZONE_PALETTE_LIGHT;
    return table[zoneId] || table.unknown;
  }

  function zoneIdForZ(z) {
    if (z === null || z === undefined || !Number.isFinite(z)) return "unknown";
    if (z < 0.1) return "undervalued";
    if (z < 1.5) return "accumulation";
    if (z < 3.5) return "neutral";
    if (z < 6.0) return "elevated";
    return "overheated";
  }
  const AUTO_CHECK_MS = 30 * 60 * 1000;
  const FOREGROUND_COOLDOWN_MS = 5 * 60 * 1000;
  const LIVE_POLL_BASE_MS = 10 * 1000;
  const LIVE_POLL_MAX_MS = 60 * 1000;
  const LIVE_FETCH_TIMEOUT_MS = 6000;
  const SPOT_PROVIDERS = [
    {
      name: "Coinbase",
      url: "https://api.coinbase.com/v2/prices/BTC-USD/spot",
      parse: (data) => Number(data && data.data && data.data.amount),
    },
    {
      name: "Kraken",
      url: "https://api.kraken.com/0/public/Ticker?pair=XBTUSD",
      parse: (data) => {
        const result = data && data.result;
        if (!result || typeof result !== "object") return NaN;
        const firstPair = Object.values(result)[0];
        return Number(firstPair && firstPair.c && firstPair.c[0]);
      },
    },
  ];
  const GAUGE_MIN = -1.0;
  const GAUGE_MAX = 8.0;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const TOUCH_UNHOVER_GUARD_MS = 2500;
  const IS_TOUCH_DEVICE =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;

  const state = {
    payload: null,
    view: "zscore",          // "zscore" | "caps" | "mvrv"
    stdMode: "cumulative",   // "cumulative" | "global"
    range: "all",            // "30" | "90" | "365" | "730" | "1460" | "all"
    yScale: "auto",          // "auto" | "low" | "cycles" | "full"
    showBtcPrice: true,
    prevShowBtcPrice: true,
    focusZScore: false,
    showRangeSlider: false,
    dragMode: IS_TOUCH_DEVICE ? "inspect" : "zoom", // "inspect" | "zoom" | "pan"
    layoutRevision: 0,
    plotlyEventsBound: false,
    touchEventsBound: false,
    lastTouchMs: 0,
    renderedPrimaryPoints: [],
    swRegistration: null,
    swReloaded: false,
    customXRange: null,      // [startIsoDate, endIsoDate] when using + / − zoom buttons
    isLoading: false,
    lastFetchAtMs: 0,
    deferredInstallPrompt: null,
    liveTimerId: null,
    livePollMs: LIVE_POLL_BASE_MS,
    liveFetchInFlight: false,
    spotTraceIndices: { markerIdx: -1, segmentIdx: -1 },
  };

  const els = {
    statusDot: document.getElementById("status-dot"),
    statusText: document.getElementById("status-text"),
    warningBanner: document.getElementById("warning-banner"),
    installBtn: document.getElementById("install-btn"),
    refreshBtn: document.getElementById("refresh-btn"),
    kpiZMode: document.getElementById("kpi-z-mode"),
    kpiZValue: document.getElementById("kpi-z-value"),
    kpiZonePill: document.getElementById("kpi-zone-pill"),
    kpiZSub: document.getElementById("kpi-z-sub"),
    kpiPriceValue: document.getElementById("kpi-price-value"),
    kpiPriceSource: document.getElementById("kpi-price-source"),
    kpiPriceSub: document.getElementById("kpi-price-sub"),
    kpiMvrvValue: document.getElementById("kpi-mvrv-value"),
    kpiRealizedPrice: document.getElementById("kpi-realized-price"),
    kpiMcValue: document.getElementById("kpi-mc-value"),
    kpiCapsSub: document.getElementById("kpi-caps-sub"),
    gaugeMarker: document.getElementById("gauge-marker"),
    gaugeReadout: document.getElementById("gauge-readout"),
    focusZScoreBtn: document.getElementById("focus-zscore-btn"),
    stdModeGroup: document.getElementById("std-mode-group"),
    yScaleGroup: document.getElementById("yscale-group"),
    btcOverlayLabel: document.getElementById("btc-overlay-label"),
    btcOverlayToggle: document.getElementById("btc-overlay-toggle"),
    zoomInBtn: document.getElementById("zoom-in-btn"),
    zoomOutBtn: document.getElementById("zoom-out-btn"),
    resetZoomBtn: document.getElementById("reset-zoom-btn"),
    rangeSliderToggle: document.getElementById("rangeslider-toggle"),
    crosshairReadout: document.getElementById("crosshair-readout"),
    mainChart: document.getElementById("main-chart"),
    recentTableBody: document.getElementById("recent-table-body"),
    historyMeta: document.getElementById("history-meta"),
    sourceFootnote: document.getElementById("source-footnote"),
  };

  function fmtUsd(value, decimals = 0) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    return new Intl.NumberFormat("fr-FR", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  }

  function fmtCap(value) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    if (value >= 1e12) return `$${(value / 1e12).toFixed(2).replace(".", ",")} T`;
    if (value >= 1e9) return `$${(value / 1e9).toFixed(1).replace(".", ",")} Md`;
    if (value >= 1e6) return `$${(value / 1e6).toFixed(1).replace(".", ",")} M`;
    return fmtUsd(value, 0);
  }

  function fmtNum(value, decimals = 2) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    return value.toFixed(decimals).replace(".", ",");
  }

  function fmtSigned(value, decimals = 2, suffix = "") {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    const sign = value > 0 ? "+" : "";
    return `${sign}${value.toFixed(decimals).replace(".", ",")}${suffix}`;
  }

  function fmtDateFr(isoDate) {
    if (!isoDate) return "—";
    const parts = isoDate.slice(0, 10).split("-");
    if (parts.length !== 3) return isoDate;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function fmtDateTimeFr(isoTs) {
    if (!isoTs) return "—";
    const d = new Date(isoTs);
    if (Number.isNaN(d.getTime())) return isoTs;
    return new Intl.DateTimeFormat("fr-FR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  }

  function fmtTimeSecFr(isoTs) {
    if (!isoTs) return "—";
    const d = new Date(isoTs);
    if (Number.isNaN(d.getTime())) return isoTs;
    return new Intl.DateTimeFormat("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(d);
  }

  function computePopulationStd(values) {
    let count = 0;
    let mean = 0;
    let m2 = 0;
    for (let i = 0; i < values.length; i += 1) {
      const val = values[i];
      if (!Number.isFinite(val)) continue;
      count += 1;
      const delta = val - mean;
      mean += delta / count;
      const delta2 = val - mean;
      m2 += delta * delta2;
    }
    if (count === 0) return 0;
    return Math.sqrt(Math.max(m2 / count, 0));
  }

  function classifyZoneClient(zScore) {
    if (zScore === null || zScore === undefined || !Number.isFinite(zScore)) {
      return { id: "unknown", label: "Indisponible", color: "#94a3b8" };
    }
    if (zScore < 0.1) {
      return { id: "undervalued", label: "Zone verte • Sous-évalué", color: "#22c55e" };
    }
    if (zScore < 1.5) {
      return { id: "accumulation", label: "Accumulation", color: "#84cc16" };
    }
    if (zScore < 3.5) {
      return { id: "neutral", label: "Neutre / Expansion", color: "#eab308" };
    }
    if (zScore < 6.0) {
      return { id: "elevated", label: "Zone haute / Euphorie", color: "#f97316" };
    }
    return { id: "overheated", label: "Zone rouge • Surchauffe", color: "#ef4444" };
  }

  function buildClientLivePoint(payload, livePrice, source, fetchedAtIso) {
    const closed = payload && payload.latest_closed;
    const series = payload && payload.series;
    if (!closed || !series || !Array.isArray(series.dates) || !series.dates.length) {
      return null;
    }
    if (!Number.isFinite(livePrice) || livePrice <= 0) return null;

    const effectiveLiveDate = new Date().toISOString().slice(0, 10);
    const lastIdx = series.dates.length - 1;
    const lastDate = series.dates[lastIdx];
    const liveSupply = closed.supply_btc;
    const liveRc = closed.realized_cap_usd;
    const liveMc = livePrice * liveSupply;
    const liveMvrv = liveMc / liveRc;
    const liveRp = liveRc / liveSupply;

    let liveMcSeries;
    let refDate = null;
    let refPrice = null;
    let refZCum = null;

    if (effectiveLiveDate > lastDate) {
      liveMcSeries = series.market_caps.concat([liveMc]);
      refDate = closed.date;
      refPrice = closed.price_usd;
      refZCum = closed.z_score_cumulative;
    } else {
      liveMcSeries = series.market_caps.slice(0, -1).concat([liveMc]);
      if (lastIdx >= 1) {
        refDate = series.dates[lastIdx - 1];
        refPrice = series.prices[lastIdx - 1];
        refZCum = series.z_score_cumulative[lastIdx - 1];
      }
    }

    const liveStd = computePopulationStd(liveMcSeries);
    const liveZCum =
      liveStd > 0 && liveMcSeries.length >= 2 ? (liveMc - liveRc) / liveStd : null;
    const liveZGlob = liveStd > 0 ? (liveMc - liveRc) / liveStd : null;

    let zDelta24h = null;
    let priceDeltaPct24h = null;
    if (refZCum !== null && liveZCum !== null && Number.isFinite(refZCum)) {
      zDelta24h = liveZCum - refZCum;
    }
    if (refPrice !== null && Number.isFinite(refPrice) && refPrice > 0) {
      priceDeltaPct24h = ((livePrice - refPrice) / refPrice) * 100;
    }

    return {
      date: effectiveLiveDate,
      price_usd: livePrice,
      market_cap_usd: liveMc,
      realized_cap_usd: liveRc,
      realized_price_usd: liveRp,
      supply_btc: liveSupply,
      mvrv: liveMvrv,
      std_cumulative: liveStd,
      std_global: liveStd,
      z_score_cumulative: liveZCum,
      z_score_global: liveZGlob,
      zone: classifyZoneClient(liveZCum),
      z_score_delta_24h: zDelta24h,
      price_delta_pct_24h: priceDeltaPct24h,
      reference_date: refDate,
      source,
      fetched_at: fetchedAtIso,
      realized_cap_date: lastDate,
      is_live: true,
      is_realtime: true,
    };
  }

  function parseIsoDateMs(isoDate) {
    return Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
  }

  function msToIsoDate(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function clamp(val, min, max) {
    return Math.min(Math.max(val, min), max);
  }

  function showWarning(message) {
    if (!message) {
      els.warningBanner.classList.add("hidden");
      els.warningBanner.textContent = "";
      return;
    }
    els.warningBanner.textContent = message;
    els.warningBanner.classList.remove("hidden");
  }

  function setLoading(loading) {
    state.isLoading = loading;
    els.refreshBtn.disabled = loading;
    els.refreshBtn.classList.toggle("loading", loading);
    if (loading && !state.payload) {
      els.statusDot.className = "status-dot loading";
      els.statusText.textContent = "Chargement des données pré-calculées…";
    }
  }

  function hexToRgba(hex, alpha) {
    const clean = hex.replace("#", "");
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function getActivePoint(payload) {
    return payload.live || payload.latest_closed;
  }

  function updateGauge(zVal, zone) {
    if (zVal === null || zVal === undefined || !Number.isFinite(zVal)) {
      els.gaugeReadout.textContent = "Indisponible";
      return;
    }
    const pct = clamp(((zVal - GAUGE_MIN) / (GAUGE_MAX - GAUGE_MIN)) * 100, 1.5, 98.5);
    els.gaugeMarker.style.left = `${pct.toFixed(2)}%`;

    let hint = "";
    if (zVal < 0.1) {
      hint = `Sortie zone verte à +${fmtNum(0.1 - zVal, 2)}`;
    } else if (zVal < 1.5) {
      hint = `Zone neutre à +${fmtNum(1.5 - zVal, 2)}`;
    } else if (zVal < 3.5) {
      hint = `Zone euphorie à +${fmtNum(3.5 - zVal, 2)}`;
    } else if (zVal < 6.0) {
      hint = `Zone rouge à +${fmtNum(6.0 - zVal, 2)}`;
    } else {
      hint = "Au-dessus du seuil historique 6,0";
    }

    els.gaugeReadout.textContent = `Actuel : ${fmtNum(zVal, 2)} • ${(zone && zone.label) || "—"} • ${hint}`;
  }

  function updateKpis(payload) {
    const meta = payload.meta || {};
    const live = payload.live;
    const closed = payload.latest_closed;
    const active = getActivePoint(payload);

    const zVal = state.stdMode === "cumulative"
      ? active.z_score_cumulative
      : active.z_score_global;

    els.kpiZMode.textContent = state.stdMode === "cumulative" ? "σ cum." : "σ glob.";
    els.kpiZValue.textContent = fmtNum(zVal, 2);

    const zone = active.zone || { id: "unknown", label: "—", color: "#DCE6F0" };
    const zoneStyle = getZoneStyle(zone.id || zoneIdForZ(zVal), "dark");
    els.kpiZonePill.textContent = zone.label;
    els.kpiZonePill.style.color = zoneStyle.text;
    els.kpiZonePill.style.borderColor = zoneStyle.border;
    els.kpiZonePill.style.backgroundColor = zoneStyle.bg;

    updateGauge(zVal, zone);

    if (live && live.z_score_delta_24h !== null && live.z_score_delta_24h !== undefined) {
      const cls = live.z_score_delta_24h >= 0 ? "delta-pos" : "delta-neg";
      els.kpiZSub.innerHTML =
        `vs clôture ${fmtDateFr(live.reference_date)} : <span class="${cls} tabular">${fmtSigned(live.z_score_delta_24h, 3)}</span>`;
    } else {
      els.kpiZSub.textContent = `Clôture du ${fmtDateFr(closed.date)} • σ glob. : ${fmtNum(closed.z_score_global, 2)}`;
    }

    els.kpiPriceValue.textContent = fmtUsd(active.price_usd, active.price_usd >= 1000 ? 0 : 2);
    if (live) {
      els.kpiPriceSource.textContent = live.is_realtime
        ? `Direct • ${live.source}`
        : `Spot • ${live.source}`;
    } else {
      els.kpiPriceSource.textContent = "Clôture CM";
    }
    if (live && live.price_delta_pct_24h !== null && live.price_delta_pct_24h !== undefined) {
      const cls = live.price_delta_pct_24h >= 0 ? "delta-pos" : "delta-neg";
      els.kpiPriceSub.innerHTML =
        `vs clôture ${fmtDateFr(live.reference_date)} : <span class="${cls} tabular">${fmtSigned(live.price_delta_pct_24h, 2, " %")}</span>`;
    } else {
      els.kpiPriceSub.textContent = `Clôture UTC du ${fmtDateFr(closed.date)}`;
    }

    els.kpiMvrvValue.textContent = `${fmtNum(active.mvrv, 2)}x`;
    els.kpiRealizedPrice.textContent = `Prix réalisé : ${fmtUsd(active.realized_price_usd, 0)}`;

    els.kpiMcValue.textContent = fmtCap(active.market_cap_usd);
    const stdUsed = state.stdMode === "cumulative" ? active.std_cumulative : active.std_global;
    els.kpiCapsSub.innerHTML = `Realized : ${fmtCap(active.realized_cap_usd)} • <span class="math-sym">σ</span> : ${fmtCap(stdUsed)}`;

    const intervalHours = meta.refresh_interval_hours || 2;
    const updatedLabel = live ? fmtDateTimeFr(live.fetched_at) : fmtDateTimeFr(meta.generated_at);
    if (meta.warning) {
      els.statusDot.className = "status-dot warn";
      showWarning(meta.warning);
    } else {
      els.statusDot.className = live ? "status-dot live" : "status-dot warn";
      showWarning("");
    }

    if (live && live.is_realtime) {
      els.statusText.textContent =
        `${APP_VERSION} • Direct 10 s • ${fmtTimeSecFr(live.fetched_at)} • MVRV au ${fmtDateFr(closed.date)}`;
    } else {
      els.statusText.textContent =
        `${APP_VERSION} • MAJ auto ${intervalHours} h • Relevé : ${updatedLabel} • Realized Cap au ${fmtDateFr(closed.date)}`;
    }
    els.historyMeta.textContent =
      `${meta.record_count.toLocaleString("fr-FR")} jours (${fmtDateFr(meta.history_start)} – ${fmtDateFr(meta.history_end)})`;
    if (els.sourceFootnote) {
      els.sourceFootnote.textContent =
        `${APP_VERSION} • Fichier statique généré le ${fmtDateTimeFr(meta.generated_at)} • Sources : ${meta.history_source}` +
        (live ? ` & spot ${live.source}.` : ".") +
        " Zéro appel API externe depuis cet appareil.";
    }
  }

  function updateRecentTable(payload) {
    const rows = [];
    if (payload.live) {
      rows.push(payload.live);
    }
    const closedRows = (payload.recent_table || []).slice(0, 10);
    for (const r of closedRows) {
      rows.push(r);
    }

    if (!rows.length) {
      els.recentTableBody.innerHTML = '<tr><td colspan="5" class="muted center">Aucune donnée.</td></tr>';
      return;
    }

    els.recentTableBody.innerHTML = rows
      .map((row) => {
        const zVal = state.stdMode === "cumulative" ? row.z_score_cumulative : row.z_score_global;
        const zoneId = (row.zone && row.zone.id) || zoneIdForZ(zVal);
        const zStyle = getZoneStyle(zoneId, "light");
        const isLive = Boolean(row.is_live);
        return `
          <tr class="${isLive ? "row-live" : ""}">
            <td class="tabular">
              ${fmtDateFr(row.date)}${isLive ? '<span class="badge-live">SPOT</span>' : ""}
            </td>
            <td class="num tabular">${fmtUsd(row.price_usd, 0)}</td>
            <td class="num tabular">${fmtUsd(row.realized_price_usd, 0)}</td>
            <td class="num tabular">${fmtNum(row.mvrv, 2)}x</td>
            <td class="num tabular"><span class="z-chip" style="color:${zStyle.text};background:${zStyle.bg};border-color:${zStyle.border}">${fmtNum(zVal, 2)}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  function syncToolbarState() {
    els.focusZScoreBtn.classList.toggle("active", state.focusZScore);
    els.focusZScoreBtn.setAttribute("aria-pressed", String(state.focusZScore));
    els.btcOverlayToggle.checked = state.showBtcPrice;
    els.rangeSliderToggle.checked = state.showRangeSlider;

    els.stdModeGroup.classList.toggle("hidden", state.view !== "zscore");
    els.yScaleGroup.classList.toggle("hidden", state.view !== "zscore");
    els.btcOverlayLabel.classList.toggle("hidden", state.view === "caps");

    document.querySelectorAll("[data-view]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-view") === state.view);
    });
    document.querySelectorAll("[data-std]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-std") === state.stdMode);
    });
    document.querySelectorAll("[data-range]").forEach((b) => {
      b.classList.toggle("active", !state.customXRange && b.getAttribute("data-range") === state.range);
    });
    document.querySelectorAll("[data-yscale]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-yscale") === state.yScale);
    });
    document.querySelectorAll("[data-dragmode]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-dragmode") === state.dragMode);
    });
    els.mainChart.classList.toggle("mode-inspect", state.dragMode === "inspect");
  }

  function getPlotlyDragMode() {
    return state.dragMode === "inspect" ? false : state.dragMode;
  }

  function zoneColorForZ(z) {
    return getZoneStyle(zoneIdForZ(z), "light").text;
  }

  function buildRenderedPrimaryPoints(slice, live, includeLive) {
    const points = [];
    for (let i = 0; i < slice.dates.length; i += 1) {
      const zVal = state.stdMode === "cumulative" ? slice.zCum[i] : slice.zGlob[i];
      let yVal = zVal;
      if (state.view === "caps") yVal = slice.marketCaps[i];
      else if (state.view === "mvrv") yVal = slice.mvrv[i];
      if (yVal === null || yVal === undefined || !Number.isFinite(yVal)) continue;
      points.push({
        ms: parseIsoDateMs(slice.dates[i]),
        x: slice.dates[i],
        y: yVal,
        price: slice.prices[i],
        mvrv: slice.mvrv[i],
        z: zVal,
        marketCap: slice.marketCaps[i],
        realizedCap: slice.realizedCaps[i],
        isLive: false,
      });
    }
    if (includeLive && live) {
      const liveZ = state.stdMode === "cumulative" ? live.z_score_cumulative : live.z_score_global;
      let liveY = liveZ;
      if (state.view === "caps") liveY = live.market_cap_usd;
      else if (state.view === "mvrv") liveY = live.mvrv;
      if (liveY !== null && liveY !== undefined && Number.isFinite(liveY)) {
        const lastDate = points.length ? points[points.length - 1].x : "";
        const entry = {
          ms: parseIsoDateMs(live.date),
          x: live.date,
          y: liveY,
          price: live.price_usd,
          mvrv: live.mvrv,
          z: liveZ,
          marketCap: live.market_cap_usd,
          realizedCap: live.realized_cap_usd,
          isLive: true,
        };
        if (live.date === lastDate && points.length) {
          points[points.length - 1] = entry;
        } else if (live.date > lastDate) {
          points.push(entry);
        }
      }
    }
    return points;
  }

  function resetReadout() {
    if (!els.crosshairReadout) return;
    els.crosshairReadout.innerHTML =
      '<span class="readout-idle">Touchez ou survolez la courbe pour placer la croix</span>';
  }

  function updateReadout(ptInfo) {
    if (!els.crosshairReadout || !ptInfo) return;
    const spotTag = ptInfo.isLive ? ' <span class="badge-live">SPOT</span>' : "";
    const parts = [`<span class="ro-date">${fmtDateFr(ptInfo.x)}${spotTag}</span>`];
    if (state.view === "zscore") {
      const col = zoneColorForZ(ptInfo.z);
      parts.push(
        `<span class="ro-item">Z-Score : <span class="ro-val" style="color:${col}">${fmtNum(ptInfo.z, 2)}</span></span>`
      );
      parts.push(`<span class="ro-item">BTC : <span class="ro-val">${fmtUsd(ptInfo.price, 0)}</span></span>`);
    } else if (state.view === "caps") {
      parts.push(`<span class="ro-item">Market : <span class="ro-val" style="color:#0D2B52">${fmtCap(ptInfo.marketCap)}</span></span>`);
      parts.push(`<span class="ro-item">Realized : <span class="ro-val" style="color:#0E6B70">${fmtCap(ptInfo.realizedCap)}</span></span>`);
    } else {
      parts.push(`<span class="ro-item">MVRV : <span class="ro-val" style="color:#1E4F8A">${fmtNum(ptInfo.mvrv, 2)}x</span></span>`);
      parts.push(`<span class="ro-item">BTC : <span class="ro-val">${fmtUsd(ptInfo.price, 0)}</span></span>`);
    }
    els.crosshairReadout.innerHTML = parts.join("");
  }

  function findNearestPoint(targetMs) {
    const pts = state.renderedPrimaryPoints;
    if (!pts.length || !Number.isFinite(targetMs)) return null;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].ms < targetMs) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(pts[lo - 1].ms - targetMs) < Math.abs(pts[lo].ms - targetMs)) {
      return pts[lo - 1];
    }
    return pts[lo];
  }

  function buildSeriesSlice(payload) {
    const s = payload.series;
    const total = s.dates.length;
    let startIdx = 0;
    let endIdx = total;

    if (state.customXRange) {
      const [startDate, endDate] = state.customXRange;
      startIdx = s.dates.findIndex((d) => d >= startDate);
      if (startIdx < 0) startIdx = 0;
      let lastIdx = total - 1;
      while (lastIdx > startIdx && s.dates[lastIdx] > endDate) {
        lastIdx -= 1;
      }
      endIdx = Math.min(total, lastIdx + 1);
    } else if (state.range !== "all") {
      const days = parseInt(state.range, 10);
      if (Number.isFinite(days) && days > 0 && total > days) {
        startIdx = total - days;
      }
    }

    return {
      dates: s.dates.slice(startIdx, endIdx),
      prices: s.prices.slice(startIdx, endIdx),
      marketCaps: s.market_caps.slice(startIdx, endIdx),
      realizedCaps: s.realized_caps.slice(startIdx, endIdx),
      mvrv: s.mvrv.slice(startIdx, endIdx),
      zCum: s.z_score_cumulative.slice(startIdx, endIdx),
      zGlob: s.z_score_global.slice(startIdx, endIdx),
    };
  }

  function computeZScoreBounds(zValues, liveZ, includeLive, isFullAllCum) {
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const v of zValues) {
      if (v !== null && Number.isFinite(v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    if (includeLive && liveZ !== null && Number.isFinite(liveZ)) {
      minVal = Math.min(minVal, liveZ);
      maxVal = Math.max(maxVal, liveZ);
    }
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
      return [-1.0, 4.0];
    }

    if (state.yScale === "low") {
      return [Math.min(-1.0, Math.floor((minVal - 0.2) * 10) / 10), Math.max(4.0, Math.ceil((maxVal + 0.3) * 10) / 10)];
    }
    if (state.yScale === "cycles") {
      return [Math.min(-1.0, Math.floor(minVal - 0.3)), Math.max(10.0, Math.ceil(maxVal + 0.5))];
    }
    if (state.yScale === "full") {
      return [Math.min(-1.2, Math.floor(minVal - 0.5)), Math.max(8.5, Math.ceil(maxVal + 1.0))];
    }

    // Mode "auto" : vrai ajustement serré sur la période affichée (pas de plancher artificiel à 8.5 !)
    if (isFullAllCum) {
      const capTop = liveZ !== null && Number.isFinite(liveZ) ? Math.max(10.5, Math.ceil(liveZ + 1.0)) : 10.5;
      return [Math.min(-1.2, Math.floor((minVal - 0.3) * 10) / 10), capTop];
    }

    const rawSpan = Math.max(maxVal - minVal, 0.5);
    const pad = Math.max(rawSpan * 0.16, 0.12);
    let bottomBound = minVal - pad;
    let topBound = maxVal + pad;

    // Assurer une lisibilité confortable si la plage est quasi plate
    if (topBound - bottomBound < 0.6) {
      const mid = (topBound + bottomBound) / 2;
      bottomBound = mid - 0.3;
      topBound = mid + 0.3;
    }

    return [Math.floor(bottomBound * 20) / 20, Math.ceil(topBound * 20) / 20];
  }

  function renderChart(payload) {
    if (typeof window.Plotly === "undefined") {
      showWarning(
        "La bibliothèque graphique Plotly.js n'est pas encore en cache (hors-ligne). Les indicateurs chiffrés et le tableau restent disponibles."
      );
      els.mainChart.innerHTML = '<div class="chart-placeholder">Plotly.js indisponible hors-ligne.</div>';
      return;
    }

    syncToolbarState();

    const isMobile = window.innerWidth < 640;
    const slice = buildSeriesSlice(payload);
    const live = payload.live;
    const lastHistDate = payload.series.dates[payload.series.dates.length - 1];
    const includeLive =
      Boolean(live) &&
      (!state.customXRange || live.date <= state.customXRange[1] || state.customXRange[1] >= lastHistDate);

    const traces = [];
    const shapes = [];
    let y2Config = null;
    state.spotTraceIndices = { markerIdx: -1, segmentIdx: -1 };

    const bottomMargin = state.showRangeSlider
      ? (isMobile ? 104 : 90)
      : (isMobile ? 68 : 42);

    state.layoutRevision += 1;
    hideCrosshair();
    state.renderedPrimaryPoints = buildRenderedPrimaryPoints(slice, live, includeLive);

    const baseLayout = {
      paper_bgcolor: "#FFFFFF",
      plot_bgcolor: "#F7FAFC",
      dragmode: getPlotlyDragMode(),
      datarevision: state.layoutRevision,
      hoverdistance: 50,
      font: {
        color: "#07172C",
        family: "Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
        size: isMobile ? 10.5 : 12,
      },
      margin: isMobile
        ? { l: 42, r: state.showBtcPrice && state.view !== "caps" ? 44 : 14, t: 14, b: bottomMargin }
        : { l: 62, r: state.showBtcPrice && state.view !== "caps" ? 66 : 24, t: 30, b: bottomMargin },
      hovermode: "x unified",
      hoverlabel: {
        bgcolor: "#FFFFFF",
        bordercolor: "#0D2B52",
        font: { color: "#07172C", size: isMobile ? 11 : 12 },
      },
      legend: isMobile
        ? {
            orientation: "h",
            x: 0.5,
            xanchor: "center",
            y: state.showRangeSlider ? -0.34 : -0.18,
            yanchor: "top",
            bgcolor: "rgba(0,0,0,0)",
            font: { size: 10.5, color: "#0D2B52" },
          }
        : {
            orientation: "h",
            x: 0,
            y: 1.08,
            bgcolor: "rgba(0,0,0,0)",
            font: { size: 12, color: "#0D2B52" },
          },
      xaxis: {
        gridcolor: "rgba(13, 43, 82, 0.08)",
        linecolor: "#DCE6F0",
        zeroline: false,
        autorange: !state.customXRange,
        range: state.customXRange ? state.customXRange.slice() : undefined,
        showspikes: false,
        rangeslider: {
          visible: state.showRangeSlider,
          thickness: 0.1,
          bgcolor: "#F7FAFC",
          bordercolor: "#DCE6F0",
        },
      },
    };

    if (state.view === "zscore") {
      const zValues = state.stdMode === "cumulative" ? slice.zCum : slice.zGlob;
      const zLabel = state.stdMode === "cumulative" ? "MVRV Z-Score (σ cum.)" : "MVRV Z-Score (σ glob.)";
      const liveZ = live ? (state.stdMode === "cumulative" ? live.z_score_cumulative : live.z_score_global) : null;
      const isFullAllCum =
        state.stdMode === "cumulative" &&
        state.range === "all" &&
        !state.customXRange;

      const [bottomBound, topBound] = computeZScoreBounds(zValues, liveZ, includeLive, isFullAllCum);

      // Bandes colorées vert (< 0.1) et rouge (> 6.0) uniquement si dans la plage visible
      if (bottomBound < 0.1) {
        shapes.push({
          type: "rect",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: bottomBound,
          y1: Math.min(0.1, topBound),
          fillcolor: "rgba(16, 185, 129, 0.11)",
          line: { width: 0 },
          layer: "below",
        });
      }
      if (topBound > 6.0) {
        shapes.push({
          type: "rect",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: Math.max(6.0, bottomBound),
          y1: topBound,
          fillcolor: "rgba(220, 38, 38, 0.10)",
          line: { width: 0 },
          layer: "below",
        });
      }

      // Lignes de repère visibles
      const refLines = [
        { y: 0, color: "rgba(15, 118, 110, 0.6)", width: 1.2, dash: "dash" },
        { y: 1.5, color: "rgba(161, 98, 7, 0.32)", width: 1, dash: "dot" },
        { y: 3.5, color: "rgba(194, 65, 12, 0.35)", width: 1, dash: "dot" },
        { y: 6, color: "rgba(185, 28, 28, 0.55)", width: 1.1, dash: "dash" },
        { y: 7, color: "rgba(185, 28, 28, 0.32)", width: 1, dash: "dot" },
      ];
      for (const line of refLines) {
        if (line.y >= bottomBound && line.y <= topBound) {
          shapes.push({
            type: "line",
            xref: "paper",
            yref: "y",
            x0: 0,
            x1: 1,
            y0: line.y,
            y1: line.y,
            line: { color: line.color, width: line.width, dash: line.dash },
          });
        }
      }

      if (state.showBtcPrice) {
        traces.push({
          name: isMobile ? "Prix BTC (log)" : "Prix BTC (USD, log)",
          x: slice.dates,
          y: slice.prices,
          yaxis: "y2",
          type: "scatter",
          mode: "lines",
          line: { color: "rgba(30, 79, 138, 0.42)", width: 1.3 },
          hovertemplate: "$%{y:,.0f}<extra>Prix BTC</extra>",
        });
      }

      traces.push({
        name: zLabel,
        x: slice.dates,
        y: zValues,
        type: "scatter",
        mode: "lines",
        line: { color: "#0D2B52", width: state.focusZScore ? (isMobile ? 2.2 : 2.6) : (isMobile ? 1.9 : 2.2) },
        fill: state.focusZScore ? "tozeroy" : "none",
        fillcolor: state.focusZScore ? "rgba(30, 79, 138, 0.13)" : undefined,
        hovertemplate: "%{y:.2f}<extra>Z-Score</extra>",
      });

      if (includeLive && liveZ !== null && Number.isFinite(liveZ) && slice.dates.length) {
        const lastDate = slice.dates[slice.dates.length - 1];
        const lastZ = zValues[zValues.length - 1];
        if (live.date > lastDate && lastZ !== null) {
          state.spotTraceIndices.segmentIdx = traces.length;
          traces.push({
            name: "Projection spot",
            x: [lastDate, live.date],
            y: [lastZ, liveZ],
            type: "scatter",
            mode: "lines",
            showlegend: false,
            line: { color: "#1CA3A8", width: 1.8, dash: "dot" },
            hoverinfo: "skip",
          });
        }
        state.spotTraceIndices.markerIdx = traces.length;
        traces.push({
          name: `Spot (${live.source})`,
          x: [live.date],
          y: [liveZ],
          type: "scatter",
          mode: "markers",
          marker: {
            color: "#1CA3A8",
            size: isMobile ? 9 : 11,
            line: { color: "#0D2B52", width: 2.2 },
          },
          hovertemplate: `%{y:.2f} (Prix: $${live.price_usd.toLocaleString("en-US", { maximumFractionDigits: 0 })})<extra>Spot</extra>`,
        });
      }

      baseLayout.yaxis = {
        title: isMobile ? undefined : { text: "MVRV Z-Score", font: { color: "#0D2B52" } },
        gridcolor: "rgba(13, 43, 82, 0.08)",
        zeroline: false,
        range: [bottomBound, topBound],
      };

      if (state.showBtcPrice) {
        y2Config = {
          title: isMobile ? undefined : { text: "Prix BTC (USD, log)", font: { color: "#3A5475" } },
          overlaying: "y",
          side: "right",
          type: "log",
          tickprefix: "$",
          showgrid: false,
        };
      }
    } else if (state.view === "caps") {
      traces.push({
        name: "Market Cap",
        x: slice.dates,
        y: slice.marketCaps,
        type: "scatter",
        mode: "lines",
        line: { color: "#0D2B52", width: 2.2 },
        hovertemplate: "$%{y:,.0f}<extra>Market Cap</extra>",
      });
      traces.push({
        name: "Realized Cap",
        x: slice.dates,
        y: slice.realizedCaps,
        type: "scatter",
        mode: "lines",
        line: { color: "#1CA3A8", width: 2.2 },
        hovertemplate: "$%{y:,.0f}<extra>Realized Cap</extra>",
      });
      if (includeLive) {
        state.spotTraceIndices.markerIdx = traces.length;
        traces.push({
          name: "Market Cap (spot)",
          x: [live.date],
          y: [live.market_cap_usd],
          type: "scatter",
          mode: "markers",
          marker: {
            color: "#1CA3A8",
            size: isMobile ? 9 : 11,
            line: { color: "#0D2B52", width: 2.2 },
          },
          hovertemplate: "$%{y:,.0f}<extra>Spot</extra>",
        });
      }
      baseLayout.yaxis = {
        title: isMobile ? undefined : { text: "Capitalisation (USD, log)", font: { color: "#0D2B52" } },
        type: "log",
        tickprefix: "$",
        gridcolor: "rgba(13, 43, 82, 0.08)",
      };
    } else {
      shapes.push(
        {
          type: "line",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: 1,
          y1: 1,
          line: { color: "rgba(15, 118, 110, 0.6)", width: 1.2, dash: "dash" },
        },
        {
          type: "line",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: 3.5,
          y1: 3.5,
          line: { color: "rgba(185, 28, 28, 0.55)", width: 1.1, dash: "dash" },
        }
      );

      if (state.showBtcPrice) {
        traces.push({
          name: isMobile ? "Prix BTC (log)" : "Prix BTC (USD, log)",
          x: slice.dates,
          y: slice.prices,
          yaxis: "y2",
          type: "scatter",
          mode: "lines",
          line: { color: "rgba(30, 79, 138, 0.38)", width: 1.3 },
          hovertemplate: "$%{y:,.0f}<extra>Prix BTC</extra>",
        });
      }

      traces.push({
        name: "Ratio MVRV",
        x: slice.dates,
        y: slice.mvrv,
        type: "scatter",
        mode: "lines",
        line: { color: "#1E4F8A", width: isMobile ? 1.8 : 2.0 },
        hovertemplate: "%{y:.2f}x<extra>MVRV</extra>",
      });

      if (includeLive) {
        state.spotTraceIndices.markerIdx = traces.length;
        traces.push({
          name: "MVRV (spot)",
          x: [live.date],
          y: [live.mvrv],
          type: "scatter",
          mode: "markers",
          marker: {
            color: "#1CA3A8",
            size: isMobile ? 9 : 11,
            line: { color: "#0D2B52", width: 2.2 },
          },
          hovertemplate: "%{y:.2f}x<extra>Spot</extra>",
        });
      }

      baseLayout.yaxis = {
        title: isMobile ? undefined : { text: "Ratio MVRV (x)", font: { color: "#1E4F8A" } },
        gridcolor: "rgba(13, 43, 82, 0.08)",
        zeroline: false,
      };
      if (state.showBtcPrice) {
        y2Config = {
          title: isMobile ? undefined : { text: "Prix BTC (USD, log)", font: { color: "#3A5475" } },
          overlaying: "y",
          side: "right",
          type: "log",
          tickprefix: "$",
          showgrid: false,
        };
      }
    }

    if (y2Config) {
      baseLayout.yaxis2 = y2Config;
    }
    baseLayout.shapes = shapes;

    els.mainChart.querySelectorAll(".chart-placeholder").forEach((node) => node.remove());
    window.Plotly.react(els.mainChart, traces, baseLayout, {
      responsive: true,
      displaylogo: false,
      displayModeBar: !isMobile,
      modeBarButtonsToRemove: ["lasso2d", "select2d", "autoScale2d"],
      scrollZoom: true,
    });

    ensureCrosshairOverlay();
    bindPlotlyCrosshairEvents();
    bindTouchCrosshairEvents();
  }

  function ensureCrosshairOverlay() {
    let svg = els.mainChart.querySelector(".crosshair-overlay");
    if (!svg) {
      const ns = "http://www.w3.org/2000/svg";
      svg = document.createElementNS(ns, "svg");
      svg.classList.add("crosshair-overlay", "hidden");
      svg.setAttribute("aria-hidden", "true");

      const vLine = document.createElementNS(ns, "line");
      vLine.classList.add("crosshair-v");

      const hLine = document.createElementNS(ns, "line");
      hLine.classList.add("crosshair-h");

      const dot = document.createElementNS(ns, "circle");
      dot.classList.add("crosshair-dot");
      dot.setAttribute("r", "5.5");

      svg.appendChild(vLine);
      svg.appendChild(hLine);
      svg.appendChild(dot);
    }
    els.mainChart.appendChild(svg);
    return svg;
  }

  function drawCrosshair(px, py, left, right, top, bottom) {
    if (
      !Number.isFinite(px) ||
      !Number.isFinite(py) ||
      !Number.isFinite(left) ||
      !Number.isFinite(right) ||
      !Number.isFinite(top) ||
      !Number.isFinite(bottom) ||
      px < left - 2 ||
      px > right + 2 ||
      py < top - 2 ||
      py > bottom + 2
    ) {
      hideCrosshair();
      return;
    }

    const svg = ensureCrosshairOverlay();
    const vLine = svg.querySelector(".crosshair-v");
    const hLine = svg.querySelector(".crosshair-h");
    const dot = svg.querySelector(".crosshair-dot");

    vLine.setAttribute("x1", px.toFixed(1));
    vLine.setAttribute("x2", px.toFixed(1));
    vLine.setAttribute("y1", top.toFixed(1));
    vLine.setAttribute("y2", bottom.toFixed(1));

    hLine.setAttribute("x1", left.toFixed(1));
    hLine.setAttribute("x2", right.toFixed(1));
    hLine.setAttribute("y1", py.toFixed(1));
    hLine.setAttribute("y2", py.toFixed(1));

    dot.setAttribute("cx", px.toFixed(1));
    dot.setAttribute("cy", py.toFixed(1));

    svg.classList.remove("hidden");
  }

  function hideCrosshair() {
    const svg = els.mainChart.querySelector(".crosshair-overlay");
    if (svg) {
      svg.classList.add("hidden");
    }
    resetReadout();
  }

  function updateCrosshairAtClientPoint(clientX, clientY) {
    const fullLayout = els.mainChart && els.mainChart._fullLayout;
    if (!fullLayout || !fullLayout.xaxis || !fullLayout.yaxis || !state.renderedPrimaryPoints.length) {
      return;
    }

    const xa = fullLayout.xaxis;
    const ya = fullLayout.yaxis;
    const rect = els.mainChart.getBoundingClientRect();
    const left = xa._offset;
    const right = left + xa._length;
    const top = ya._offset;
    const bottom = top + ya._length;
    const relX = clientX - rect.left;
    const relY = clientY - rect.top;

    if (relX < left - 12 || relX > right + 12 || relY < top - 16 || relY > bottom + 16) {
      return;
    }

    const clampedRelX = clamp(relX - left, 0, xa._length);
    let targetMs = NaN;
    if (typeof xa.p2l === "function") {
      const raw = xa.p2l(clampedRelX);
      if (typeof raw === "number" && Number.isFinite(raw)) {
        targetMs = raw;
      }
    }
    if (!Number.isFinite(targetMs) && typeof xa.p2d === "function") {
      const rawDate = xa.p2d(clampedRelX);
      targetMs = parseIsoDateMs(String(rawDate));
    }

    const ptInfo = findNearestPoint(targetMs);
    if (!ptInfo) return;

    const xRaw = typeof xa.d2p === "function" ? xa.d2p(ptInfo.x) : xa.l2p(ptInfo.ms);
    const yRaw = typeof ya.d2p === "function" ? ya.d2p(ptInfo.y) : ya.l2p(ptInfo.y);
    const px = left + xRaw;
    const py = top + yRaw;

    drawCrosshair(px, py, left, right, top, bottom);
    updateReadout(ptInfo);
  }

  function updateCrosshairFromHover(eventData) {
    if (!eventData || !Array.isArray(eventData.points) || !eventData.points.length) {
      if (Date.now() - state.lastTouchMs > TOUCH_UNHOVER_GUARD_MS) {
        hideCrosshair();
      }
      return;
    }

    const primaryLinePt = eventData.points.find(
      (p) => p.yaxis && p.yaxis._id === "y" && p.data && p.data.mode === "lines"
    );
    const primaryAxisPt = eventData.points.find((p) => p.yaxis && p.yaxis._id === "y");
    const pt = primaryLinePt || primaryAxisPt || eventData.points[0];

    if (!pt || !pt.xaxis || !pt.yaxis) {
      return;
    }

    const xRaw = typeof pt.xaxis.d2p === "function" ? pt.xaxis.d2p(pt.x) : pt.xaxis.l2p(pt.x);
    const yRaw = typeof pt.yaxis.d2p === "function" ? pt.yaxis.d2p(pt.y) : pt.yaxis.l2p(pt.y);
    const left = pt.xaxis._offset;
    const right = left + pt.xaxis._length;
    const top = pt.yaxis._offset;
    const bottom = top + pt.yaxis._length;

    drawCrosshair(left + xRaw, top + yRaw, left, right, top, bottom);
    const ptInfo = findNearestPoint(parseIsoDateMs(String(pt.x)));
    if (ptInfo) {
      updateReadout(ptInfo);
    }
  }

  function bindPlotlyCrosshairEvents() {
    if (state.plotlyEventsBound || typeof els.mainChart.on !== "function") return;
    state.plotlyEventsBound = true;
    els.mainChart.on("plotly_hover", updateCrosshairFromHover);
    els.mainChart.on("plotly_click", updateCrosshairFromHover);
    els.mainChart.on("plotly_unhover", () => {
      // Sur Android, l'événement unhover synthétique suit parfois immédiatement le tap
      if (Date.now() - state.lastTouchMs > TOUCH_UNHOVER_GUARD_MS) {
        hideCrosshair();
      }
    });
    els.mainChart.on("plotly_relayout", () => {
      if (Date.now() - state.lastTouchMs > 600) {
        hideCrosshair();
      }
    });
  }

  function bindTouchCrosshairEvents() {
    if (state.touchEventsBound) return;
    state.touchEventsBound = true;

    els.mainChart.addEventListener(
      "touchstart",
      (event) => {
        if (!event.touches || !event.touches.length) return;
        if (event.touches.length >= 2) {
          hideCrosshair();
          return;
        }
        state.lastTouchMs = Date.now();
        const t = event.touches[0];
        updateCrosshairAtClientPoint(t.clientX, t.clientY);
      },
      { passive: true, capture: true }
    );

    els.mainChart.addEventListener(
      "touchmove",
      (event) => {
        if (!event.touches || !event.touches.length) return;
        if (event.touches.length >= 2) {
          hideCrosshair();
          return;
        }
        if (state.dragMode !== "inspect") return;
        event.preventDefault();
        state.lastTouchMs = Date.now();
        const t = event.touches[0];
        updateCrosshairAtClientPoint(t.clientX, t.clientY);
      },
      { passive: false, capture: true }
    );

    els.mainChart.addEventListener(
      "touchend",
      () => {
        state.lastTouchMs = Date.now();
      },
      { passive: true, capture: true }
    );

    document.addEventListener(
      "touchstart",
      (event) => {
        if (!els.mainChart.contains(event.target)) {
          hideCrosshair();
        }
      },
      { passive: true }
    );
  }

  function getActiveDateRange() {
    if (!state.payload || !state.payload.series.dates.length) return null;
    const dates = state.payload.series.dates;
    const endDate = state.customXRange
      ? state.customXRange[1]
      : (state.payload.live ? state.payload.live.date : dates[dates.length - 1]);

    if (state.customXRange) {
      return [parseIsoDateMs(state.customXRange[0]), parseIsoDateMs(endDate)];
    }

    const slice = buildSeriesSlice(state.payload);
    if (!slice.dates.length) return null;
    return [parseIsoDateMs(slice.dates[0]), parseIsoDateMs(endDate)];
  }

  function zoomChart(factor) {
    if (!state.payload) return;
    const dates = state.payload.series.dates;
    const minHistMs = parseIsoDateMs(dates[0]);
    const maxHistMs = parseIsoDateMs(state.payload.live ? state.payload.live.date : dates[dates.length - 1]);
    const active = getActiveDateRange();
    if (!active) return;

    const [curStart, curEnd] = active;
    const curSpan = Math.max(curEnd - curStart, 14 * DAY_MS);
    const fullSpan = Math.max(maxHistMs - minHistMs, 14 * DAY_MS);
    const nextSpan = clamp(curSpan * factor, 14 * DAY_MS, fullSpan);

    if (nextSpan >= fullSpan * 0.98) {
      state.customXRange = null;
      state.range = "all";
    } else {
      // Ancré sur la droite (données les plus récentes) pour ne jamais perdre le point du jour
      const nextEnd = curEnd;
      let nextStart = nextEnd - nextSpan;
      if (nextStart < minHistMs) {
        nextStart = minHistMs;
      }
      state.customXRange = [msToIsoDate(nextStart), msToIsoDate(nextEnd)];
    }
    renderChart(state.payload);
  }

  function resetZoom() {
    state.customXRange = null;
    if (state.payload) {
      renderChart(state.payload);
    }
  }

  function toggleFocusMode() {
    if (!state.focusZScore) {
      state.prevShowBtcPrice = state.showBtcPrice;
      state.focusZScore = true;
      state.view = "zscore";
      state.showBtcPrice = false;
      state.yScale = "auto";
    } else {
      state.focusZScore = false;
      state.showBtcPrice = state.prevShowBtcPrice;
    }
    renderAll();
  }

  function updateSpotPointOnChart(livePoint) {
    if (
      !livePoint ||
      typeof window.Plotly === "undefined" ||
      !els.mainChart ||
      !Array.isArray(els.mainChart.data)
    ) {
      return;
    }

    const { markerIdx, segmentIdx } = state.spotTraceIndices;
    if (markerIdx < 0 || !els.mainChart.data[markerIdx]) return;

    const liveZ =
      state.stdMode === "cumulative"
        ? livePoint.z_score_cumulative
        : livePoint.z_score_global;

    let liveY = liveZ;
    let traceName = `Spot (${livePoint.source})`;
    let hoverTpl = `%{y:.2f} (Prix: $${livePoint.price_usd.toLocaleString("en-US", { maximumFractionDigits: 0 })})<extra>Spot</extra>`;

    if (state.view === "caps") {
      liveY = livePoint.market_cap_usd;
      traceName = "Market Cap (spot)";
      hoverTpl = "$%{y:,.0f}<extra>Spot</extra>";
    } else if (state.view === "mvrv") {
      liveY = livePoint.mvrv;
      traceName = "MVRV (spot)";
      hoverTpl = "%{y:.2f}x<extra>Spot</extra>";
    }

    if (liveY === null || liveY === undefined || !Number.isFinite(liveY)) return;

    try {
      window.Plotly.restyle(
        els.mainChart,
        {
          x: [[livePoint.date]],
          y: [[liveY]],
          name: [traceName],
          hovertemplate: [hoverTpl],
        },
        [markerIdx]
      );

      if (state.view === "zscore" && segmentIdx >= 0 && els.mainChart.data[segmentIdx]) {
        const segX = els.mainChart.data[segmentIdx].x;
        const segY = els.mainChart.data[segmentIdx].y;
        if (Array.isArray(segX) && segX.length === 2 && Array.isArray(segY) && segY.length === 2) {
          window.Plotly.restyle(
            els.mainChart,
            {
              x: [[segX[0], livePoint.date]],
              y: [[segY[0], liveY]],
            },
            [segmentIdx]
          );
        }
      }
    } catch (_err) {
      // Ne pas interrompre le polling si le graphe est en cours de redimensionnement
    }

    // Mettre à jour le dernier point live pour la croix (+)
    if (state.renderedPrimaryPoints.length) {
      const lastPt = state.renderedPrimaryPoints[state.renderedPrimaryPoints.length - 1];
      if (lastPt && lastPt.isLive) {
        lastPt.ms = parseIsoDateMs(livePoint.date);
        lastPt.x = livePoint.date;
        lastPt.y = liveY;
        lastPt.price = livePoint.price_usd;
        lastPt.mvrv = livePoint.mvrv;
        lastPt.z = liveZ;
        lastPt.marketCap = livePoint.market_cap_usd;
        lastPt.realizedCap = livePoint.realized_cap_usd;
      }
    }
  }

  function applyLiveSpotUpdate(livePoint) {
    if (!state.payload || !livePoint) return;
    state.payload.live = livePoint;
    updateKpis(state.payload);
    updateRecentTable(state.payload);
    updateSpotPointOnChart(livePoint);
  }

  async function fetchLiveSpotFromProviders() {
    for (const provider of SPOT_PROVIDERS) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timerId = controller
        ? setTimeout(() => controller.abort(), LIVE_FETCH_TIMEOUT_MS)
        : null;
      try {
        const res = await fetch(provider.url, {
          cache: "no-store",
          signal: controller ? controller.signal : undefined,
        });
        if (!res.ok) continue;
        const json = await res.json();
        const price = provider.parse(json);
        if (Number.isFinite(price) && price > 0) {
          return {
            price,
            source: provider.name,
            fetchedAt: new Date().toISOString(),
          };
        }
      } catch (_err) {
        continue;
      } finally {
        if (timerId !== null) clearTimeout(timerId);
      }
    }
    return null;
  }

  function stopLivePolling() {
    if (state.liveTimerId !== null) {
      clearTimeout(state.liveTimerId);
      state.liveTimerId = null;
    }
  }

  function scheduleNextLivePoll() {
    stopLivePolling();
    if (document.visibilityState !== "visible") return;
    state.liveTimerId = setTimeout(() => {
      state.liveTimerId = null;
      pollLiveSpot(false);
    }, state.livePollMs);
  }

  async function pollLiveSpot(forceNow = false) {
    if (!state.payload || state.liveFetchInFlight) return;
    if (!forceNow && document.visibilityState !== "visible") return;

    state.liveFetchInFlight = true;
    try {
      const spot = await fetchLiveSpotFromProviders();
      if (spot) {
        state.livePollMs = LIVE_POLL_BASE_MS;
        const livePoint = buildClientLivePoint(
          state.payload,
          spot.price,
          spot.source,
          spot.fetchedAt
        );
        if (livePoint) {
          applyLiveSpotUpdate(livePoint);
        }
      } else {
        // Backoff silencieux : conservation du dernier point connu (mvrv.json)
        state.livePollMs = Math.min(state.livePollMs * 2, LIVE_POLL_MAX_MS);
      }
    } finally {
      state.liveFetchInFlight = false;
      scheduleNextLivePoll();
    }
  }

  function startLivePolling(immediate = true) {
    stopLivePolling();
    if (document.visibilityState !== "visible") return;
    if (immediate) {
      pollLiveSpot(false);
    } else {
      scheduleNextLivePoll();
    }
  }

  function renderAll() {
    if (!state.payload) return;
    updateKpis(state.payload);
    updateRecentTable(state.payload);
    renderChart(state.payload);
  }

  async function loadData(bustCache = false) {
    setLoading(true);
    try {
      const url = bustCache ? `${DATA_URL}?t=${Date.now()}` : DATA_URL;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      state.payload = data;
      state.lastFetchAtMs = Date.now();
      renderAll();
      startLivePolling(true);
    } catch (err) {
      if (!state.payload) {
        els.statusDot.className = "status-dot error";
        els.statusText.textContent = "Impossible de lire les données pré-calculées.";
        showWarning(`Erreur lors du chargement de mvrv.json : ${err.message}`);
      } else {
        els.statusDot.className = "status-dot warn";
        showWarning("Hors-ligne : affichage de la dernière version enregistrée sur l'appareil.");
      }
    } finally {
      setLoading(false);
    }
  }

  function isStandaloneMode() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function setupPwa() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (state.swReloaded) return;
        state.swReloaded = true;
        window.location.reload();
      });

      window.addEventListener("load", () => {
        navigator.serviceWorker
          .register("./sw.js")
          .then((reg) => {
            state.swRegistration = reg;
            reg.update().catch(() => {});
          })
          .catch(() => {});
      });
    }

    if (isStandaloneMode()) {
      els.installBtn.classList.add("hidden");
      return;
    }

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      state.deferredInstallPrompt = event;
      els.installBtn.classList.remove("hidden");
    });

    els.installBtn.addEventListener("click", async () => {
      const promptEvent = state.deferredInstallPrompt;
      if (!promptEvent) return;
      promptEvent.prompt();
      try {
        await promptEvent.userChoice;
      } finally {
        state.deferredInstallPrompt = null;
        els.installBtn.classList.add("hidden");
      }
    });

    window.addEventListener("appinstalled", () => {
      state.deferredInstallPrompt = null;
      els.installBtn.classList.add("hidden");
    });
  }

  function bindControls() {
    els.refreshBtn.addEventListener("click", () => {
      if (state.swRegistration) {
        state.swRegistration.update().catch(() => {});
      }
      if (!state.isLoading) {
        loadData(true);
      } else {
        pollLiveSpot(true);
      }
    });

    els.focusZScoreBtn.addEventListener("click", toggleFocusMode);

    document.querySelectorAll("[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextView = btn.getAttribute("data-view");
        state.view = nextView;
        if (nextView !== "zscore") {
          state.focusZScore = false;
        }
        renderAll();
      });
    });

    document.querySelectorAll("[data-std]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.stdMode = btn.getAttribute("data-std");
        renderAll();
      });
    });

    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.range = btn.getAttribute("data-range");
        state.customXRange = null;
        if (state.payload) {
          renderChart(state.payload);
        }
      });
    });

    document.querySelectorAll("[data-yscale]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.yScale = btn.getAttribute("data-yscale");
        if (state.payload) {
          renderChart(state.payload);
        }
      });
    });

    document.querySelectorAll("[data-dragmode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.dragMode = btn.getAttribute("data-dragmode");
        syncToolbarState();
        if (els.mainChart && typeof window.Plotly !== "undefined" && state.payload) {
          window.Plotly.relayout(els.mainChart, { dragmode: getPlotlyDragMode() });
        }
      });
    });

    els.btcOverlayToggle.addEventListener("change", () => {
      state.showBtcPrice = els.btcOverlayToggle.checked;
      if (state.showBtcPrice) {
        state.focusZScore = false;
      }
      if (state.payload) {
        renderChart(state.payload);
      }
    });

    els.rangeSliderToggle.addEventListener("change", () => {
      state.showRangeSlider = els.rangeSliderToggle.checked;
      if (state.payload) {
        renderChart(state.payload);
      }
    });

    els.zoomInBtn.addEventListener("click", () => zoomChart(0.5));
    els.zoomOutBtn.addEventListener("click", () => zoomChart(2.0));
    els.resetZoomBtn.addEventListener("click", resetZoom);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (state.swRegistration) {
          state.swRegistration.update().catch(() => {});
        }
        if (
          !state.isLoading &&
          Date.now() - state.lastFetchAtMs > FOREGROUND_COOLDOWN_MS
        ) {
          loadData(true);
        } else if (state.payload) {
          startLivePolling(true);
        }
      } else {
        stopLivePolling();
      }
    });

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.payload) {
          renderChart(state.payload);
        }
      }, 180);
    });

    setInterval(() => {
      if (document.visibilityState === "visible" && !state.isLoading) {
        loadData(true);
      }
    }, AUTO_CHECK_MS);
  }

  setupPwa();
  bindControls();
  loadData(false);
})();
