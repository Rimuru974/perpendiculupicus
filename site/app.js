(() => {
  "use strict";

  const DATA_URL = "./data/mvrv.json";
  const AUTO_CHECK_MS = 30 * 60 * 1000;      // Relecture passive du fichier statique toutes les 30 min
  const FOREGROUND_COOLDOWN_MS = 5 * 60 * 1000; // Anti-spam lors du retour au premier plan

  const state = {
    payload: null,
    view: "zscore",          // "zscore" | "caps" | "mvrv"
    stdMode: "cumulative",   // "cumulative" | "global"
    range: "all",            // "90" | "365" | "730" | "1460" | "all"
    showBtcPrice: true,
    includeSpike2010: false,
    isLoading: false,
    lastFetchAtMs: 0,
    deferredInstallPrompt: null,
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
    stdModeGroup: document.getElementById("std-mode-group"),
    spike2010Label: document.getElementById("spike-2010-label"),
    spike2010Toggle: document.getElementById("spike-2010-toggle"),
    btcOverlayLabel: document.getElementById("btc-overlay-label"),
    btcOverlayToggle: document.getElementById("btc-overlay-toggle"),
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

    const zone = active.zone || { label: "—", color: "#94a3b8" };
    els.kpiZonePill.textContent = zone.label;
    els.kpiZonePill.style.color = zone.color;
    els.kpiZonePill.style.borderColor = hexToRgba(zone.color, 0.55);
    els.kpiZonePill.style.backgroundColor = hexToRgba(zone.color, 0.14);

    if (live && live.z_score_delta_24h !== null && live.z_score_delta_24h !== undefined) {
      const cls = live.z_score_delta_24h >= 0 ? "delta-pos" : "delta-neg";
      els.kpiZSub.innerHTML =
        `vs clôture ${fmtDateFr(live.reference_date)} : <span class="${cls} tabular">${fmtSigned(live.z_score_delta_24h, 3)}</span>`;
    } else {
      els.kpiZSub.textContent = `Clôture du ${fmtDateFr(closed.date)} • σ glob. : ${fmtNum(closed.z_score_global, 2)}`;
    }

    els.kpiPriceValue.textContent = fmtUsd(active.price_usd, active.price_usd >= 1000 ? 0 : 2);
    els.kpiPriceSource.textContent = live ? `Spot • ${live.source}` : "Clôture CM";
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

    els.statusText.textContent =
      `MAJ auto toutes les ${intervalHours} h • Relevé : ${updatedLabel} • Realized Cap au ${fmtDateFr(closed.date)}`;
    els.historyMeta.textContent =
      `${meta.record_count.toLocaleString("fr-FR")} jours (${fmtDateFr(meta.history_start)} – ${fmtDateFr(meta.history_end)})`;
    els.sourceFootnote.textContent =
      `Fichier statique généré le ${fmtDateTimeFr(meta.generated_at)} • Sources : ${meta.history_source}` +
      (live ? ` & spot ${live.source}.` : ".") +
      " Zéro appel API externe depuis cet appareil.";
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
        const zoneColor = (row.zone && row.zone.color) || "#e5e7eb";
        const isLive = Boolean(row.is_live);
        return `
          <tr class="${isLive ? "row-live" : ""}">
            <td class="tabular">
              ${fmtDateFr(row.date)}${isLive ? '<span class="badge-live">SPOT</span>' : ""}
            </td>
            <td class="num tabular">${fmtUsd(row.price_usd, 0)}</td>
            <td class="num tabular">${fmtUsd(row.realized_price_usd, 0)}</td>
            <td class="num tabular">${fmtNum(row.mvrv, 2)}x</td>
            <td class="num tabular"><span class="z-chip" style="color:${zoneColor}">${fmtNum(zVal, 2)}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  function buildSeriesSlice(payload) {
    const s = payload.series;
    const total = s.dates.length;
    let startIdx = 0;

    if (state.range !== "all") {
      const days = parseInt(state.range, 10);
      if (Number.isFinite(days) && days > 0 && total > days) {
        startIdx = total - days;
      }
    }

    return {
      dates: s.dates.slice(startIdx),
      prices: s.prices.slice(startIdx),
      marketCaps: s.market_caps.slice(startIdx),
      realizedCaps: s.realized_caps.slice(startIdx),
      mvrv: s.mvrv.slice(startIdx),
      zCum: s.z_score_cumulative.slice(startIdx),
      zGlob: s.z_score_global.slice(startIdx),
    };
  }

  function renderChart(payload) {
    if (typeof window.Plotly === "undefined") {
      showWarning(
        "La bibliothèque graphique Plotly.js n'est pas encore en cache (hors-ligne). Les indicateurs chiffrés et le tableau restent disponibles."
      );
      els.mainChart.innerHTML = '<div class="chart-placeholder">Plotly.js indisponible hors-ligne.</div>';
      return;
    }

    const isMobile = window.innerWidth < 640;
    const slice = buildSeriesSlice(payload);
    const live = payload.live;

    els.stdModeGroup.classList.toggle("hidden", state.view !== "zscore");
    els.spike2010Label.classList.toggle(
      "hidden",
      !(state.view === "zscore" && state.stdMode === "cumulative" && state.range === "all")
    );
    els.btcOverlayLabel.classList.toggle("hidden", state.view === "caps");

    const traces = [];
    const shapes = [];
    let y2Config = null;

    const baseLayout = {
      paper_bgcolor: "#0e1420",
      plot_bgcolor: "#0e1420",
      font: {
        color: "#cbd5e1",
        family: "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif",
        size: isMobile ? 10.5 : 12,
      },
      margin: isMobile
        ? { l: 38, r: 44, t: 16, b: 68 }
        : { l: 62, r: 66, t: 30, b: 42 },
      hovermode: "x unified",
      hoverlabel: {
        bgcolor: "#111827",
        bordercolor: "#334155",
        font: { color: "#f8fafc", size: isMobile ? 11 : 12 },
      },
      legend: isMobile
        ? {
            orientation: "h",
            x: 0.5,
            xanchor: "center",
            y: -0.18,
            yanchor: "top",
            bgcolor: "rgba(0,0,0,0)",
            font: { size: 10.5 },
          }
        : {
            orientation: "h",
            x: 0,
            y: 1.08,
            bgcolor: "rgba(0,0,0,0)",
            font: { size: 12 },
          },
      xaxis: {
        gridcolor: "rgba(148, 163, 184, 0.1)",
        zeroline: false,
        showspikes: !isMobile,
        spikecolor: "rgba(226, 232, 240, 0.35)",
        spikethickness: 1,
      },
    };

    if (state.view === "zscore") {
      const zValues = state.stdMode === "cumulative" ? slice.zCum : slice.zGlob;
      const zLabel = state.stdMode === "cumulative" ? "MVRV Z-Score (σ cum.)" : "MVRV Z-Score (σ glob.)";
      const liveZ = live ? (state.stdMode === "cumulative" ? live.z_score_cumulative : live.z_score_global) : null;

      let dataMax = 7.5;
      let dataMin = -1.0;
      for (const v of zValues) {
        if (v !== null && Number.isFinite(v)) {
          if (v > dataMax) dataMax = v;
          if (v < dataMin) dataMin = v;
        }
      }
      if (liveZ !== null && Number.isFinite(liveZ)) {
        dataMax = Math.max(dataMax, liveZ);
        dataMin = Math.min(dataMin, liveZ);
      }

      const cap2010Spike =
        state.stdMode === "cumulative" &&
        state.range === "all" &&
        !state.includeSpike2010;

      const topBound = cap2010Spike
        ? Math.max(10.5, liveZ !== null && Number.isFinite(liveZ) ? Math.ceil(liveZ + 1.5) : 10.5)
        : Math.max(8.5, Math.ceil(dataMax + 1));
      const bottomBound = Math.min(-1.2, Math.floor(dataMin - 0.5));

      shapes.push(
        {
          type: "rect",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: Math.min(bottomBound, -1.5),
          y1: 0.1,
          fillcolor: "rgba(34, 197, 94, 0.15)",
          line: { width: 0 },
          layer: "below",
        },
        {
          type: "rect",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: 6.0,
          y1: topBound,
          fillcolor: "rgba(239, 68, 68, 0.15)",
          line: { width: 0 },
          layer: "below",
        },
        {
          type: "line",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: 0,
          y1: 0,
          line: { color: "rgba(34, 197, 94, 0.55)", width: 1, dash: "dash" },
        },
        {
          type: "line",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: 6,
          y1: 6,
          line: { color: "rgba(239, 68, 68, 0.55)", width: 1, dash: "dash" },
        },
        {
          type: "line",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: 7,
          y1: 7,
          line: { color: "rgba(239, 68, 68, 0.35)", width: 1, dash: "dot" },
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
          line: { color: "rgba(148, 163, 184, 0.52)", width: 1.3 },
          hovertemplate: "$%{y:,.0f}<extra>Prix BTC</extra>",
        });
      }

      traces.push({
        name: zLabel,
        x: slice.dates,
        y: zValues,
        type: "scatter",
        mode: "lines",
        line: { color: "#f97316", width: isMobile ? 1.8 : 2.1 },
        hovertemplate: "%{y:.2f}<extra>Z-Score</extra>",
      });

      if (live && liveZ !== null && Number.isFinite(liveZ)) {
        const lastDate = slice.dates[slice.dates.length - 1];
        const lastZ = zValues[zValues.length - 1];
        if (live.date > lastDate && lastZ !== null) {
          traces.push({
            name: "Projection spot",
            x: [lastDate, live.date],
            y: [lastZ, liveZ],
            type: "scatter",
            mode: "lines",
            showlegend: false,
            line: { color: "#f7931a", width: 1.6, dash: "dot" },
            hoverinfo: "skip",
          });
        }
        traces.push({
          name: `Spot (${live.source})`,
          x: [live.date],
          y: [liveZ],
          type: "scatter",
          mode: "markers",
          marker: {
            color: "#f7931a",
            size: isMobile ? 9 : 11,
            line: { color: "#ffffff", width: 2 },
          },
          hovertemplate: `%{y:.2f} (Prix: $${live.price_usd.toLocaleString("en-US", { maximumFractionDigits: 0 })})<extra>Spot</extra>`,
        });
      }

      baseLayout.yaxis = {
        title: isMobile ? undefined : { text: "MVRV Z-Score", font: { color: "#fdba74" } },
        gridcolor: "rgba(148, 163, 184, 0.12)",
        zeroline: false,
        range: [bottomBound, topBound],
      };

      if (state.showBtcPrice) {
        y2Config = {
          title: isMobile ? undefined : { text: "Prix BTC (USD, log)", font: { color: "#94a3b8" } },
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
        line: { color: "#f7931a", width: 2.0 },
        hovertemplate: "$%{y:,.0f}<extra>Market Cap</extra>",
      });
      traces.push({
        name: "Realized Cap",
        x: slice.dates,
        y: slice.realizedCaps,
        type: "scatter",
        mode: "lines",
        line: { color: "#38bdf8", width: 2.0 },
        hovertemplate: "$%{y:,.0f}<extra>Realized Cap</extra>",
      });
      if (live) {
        traces.push({
          name: "Market Cap (spot)",
          x: [live.date],
          y: [live.market_cap_usd],
          type: "scatter",
          mode: "markers",
          marker: {
            color: "#f7931a",
            size: isMobile ? 9 : 11,
            line: { color: "#ffffff", width: 2 },
          },
          hovertemplate: "$%{y:,.0f}<extra>Spot</extra>",
        });
      }
      baseLayout.yaxis = {
        title: isMobile ? undefined : { text: "Capitalisation (USD, log)", font: { color: "#cbd5e1" } },
        type: "log",
        tickprefix: "$",
        gridcolor: "rgba(148, 163, 184, 0.12)",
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
          line: { color: "rgba(34, 197, 94, 0.6)", width: 1.2, dash: "dash" },
        },
        {
          type: "line",
          xref: "paper",
          yref: "y",
          x0: 0,
          x1: 1,
          y0: 3.5,
          y1: 3.5,
          line: { color: "rgba(239, 68, 68, 0.55)", width: 1.1, dash: "dash" },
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
          line: { color: "rgba(148, 163, 184, 0.5)", width: 1.3 },
          hovertemplate: "$%{y:,.0f}<extra>Prix BTC</extra>",
        });
      }

      traces.push({
        name: "Ratio MVRV",
        x: slice.dates,
        y: slice.mvrv,
        type: "scatter",
        mode: "lines",
        line: { color: "#38bdf8", width: isMobile ? 1.8 : 2.0 },
        hovertemplate: "%{y:.2f}x<extra>MVRV</extra>",
      });

      if (live) {
        traces.push({
          name: "MVRV (spot)",
          x: [live.date],
          y: [live.mvrv],
          type: "scatter",
          mode: "markers",
          marker: {
            color: "#f7931a",
            size: isMobile ? 9 : 11,
            line: { color: "#ffffff", width: 2 },
          },
          hovertemplate: "%{y:.2f}x<extra>Spot</extra>",
        });
      }

      baseLayout.yaxis = {
        title: isMobile ? undefined : { text: "Ratio MVRV (x)", font: { color: "#7dd3fc" } },
        gridcolor: "rgba(148, 163, 184, 0.12)",
        zeroline: false,
      };
      if (state.showBtcPrice) {
        y2Config = {
          title: isMobile ? undefined : { text: "Prix BTC (USD, log)", font: { color: "#94a3b8" } },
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
      modeBarButtonsToRemove: ["lasso2d", "select2d"],
    });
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
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js").catch(() => {});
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
      if (!state.isLoading) {
        loadData(true);
      }
    });

    document.querySelectorAll("[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.view = btn.getAttribute("data-view");
        document.querySelectorAll("[data-view]").forEach((b) => b.classList.toggle("active", b === btn));
        renderAll();
      });
    });

    document.querySelectorAll("[data-std]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.stdMode = btn.getAttribute("data-std");
        document.querySelectorAll("[data-std]").forEach((b) => b.classList.toggle("active", b === btn));
        renderAll();
      });
    });

    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.range = btn.getAttribute("data-range");
        document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("active", b === btn));
        if (state.payload) {
          renderChart(state.payload);
        }
      });
    });

    els.btcOverlayToggle.addEventListener("change", () => {
      state.showBtcPrice = els.btcOverlayToggle.checked;
      if (state.payload) {
        renderChart(state.payload);
      }
    });

    els.spike2010Toggle.addEventListener("change", () => {
      state.includeSpike2010 = els.spike2010Toggle.checked;
      if (state.payload) {
        renderChart(state.payload);
      }
    });

    // Relecture passive du fichier statique lorsque l'app revient au premier plan
    document.addEventListener("visibilitychange", () => {
      if (
        document.visibilityState === "visible" &&
        !state.isLoading &&
        Date.now() - state.lastFetchAtMs > FOREGROUND_COOLDOWN_MS
      ) {
        loadData(true);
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

    // Vérification passive périodique du fichier statique (zéro appel API externe)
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
