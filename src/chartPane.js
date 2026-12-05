// Single Chart Pane powered by TradingView Lightweight Charts v5 + DrawingLayer

import { store, TIMEFRAME_MAP, formatDisplayPrice } from './store.js';
import { fetchKlines, mergeCandles, klineStream } from './binanceApi.js';
import { getMemoryCachedCandles, loadCachedCandles, saveCachedCandles } from './dbCache.js';
import { toVolumeSeriesData, toSingleVolumePoint, computeRSIWithState, updateRSIIncremental } from './indicators.js';
import { DrawingLayer } from './drawingLayer.js';

const LWC = window.LightweightCharts;

export function inferPricePrecision(price) {
  if (!price || price <= 0) return 2;
  if (price >= 100) return 2;
  if (price >= 1) return 4;
  if (price >= 0.01) return 5;
  if (price >= 0.0001) return 6;
  return 8;
}

export function inferCurrencyUnit(symbol, market) {
  if (market === 'KRX') return 'KRW';
  if (market === 'US') return 'USD';
  const sym = (symbol || '').toUpperCase();
  if (sym.endsWith('USDT')) return 'USDT';
  if (sym.endsWith('USDC')) return 'USDC';
  if (sym.endsWith('BUSD')) return 'BUSD';
  if (sym.endsWith('KRW')) return 'KRW';
  return 'USD';
}

function getChartThemeOptions(theme, showGrid = false) {
  const isLight = theme === 'light';
  const gridColor = isLight ? 'rgba(224, 227, 235, 0.85)' : 'rgba(42, 46, 57, 0.55)';
  return {
    layout: {
      background: { color: isLight ? '#ffffff' : '#131722' },
      textColor: isLight ? '#131722' : '#b2b5be',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: 12,
      attributionLogo: false,
      panes: {
        separatorColor: isLight ? '#e0e3eb' : '#2a2e39',
        separatorHoverColor: 'rgba(41, 98, 255, 0.5)',
        enableResize: true,
      },
    },
    grid: {
      vertLines: { visible: Boolean(showGrid), color: gridColor },
      horzLines: { visible: Boolean(showGrid), color: gridColor },
    },
    crosshair: {
      mode: LWC.CrosshairMode.Normal,
      vertLine: {
        color: 'rgba(0, 0, 0, 0)',
        width: 1,
        style: LWC.LineStyle.Dashed,
        labelVisible: true,
        labelBackgroundColor: isLight ? '#131722' : '#2a2e39',
      },
      horzLine: {
        color: 'rgba(0, 0, 0, 0)',
        width: 1,
        style: LWC.LineStyle.Dashed,
        labelVisible: true,
        labelBackgroundColor: isLight ? '#131722' : '#2a2e39',
      },
    },
    rightPriceScale: {
      borderColor: isLight ? '#e0e3eb' : '#2a2e39',
    },
    timeScale: {
      borderColor: isLight ? '#e0e3eb' : '#2a2e39',
    },
  };
}

function formatNum(v, digits = 2) {
  if (v === null || v === undefined || Number.isNaN(v)) return '-';
  return Number(v).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function formatVol(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return '-';
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + 'M';
  if (v >= 1_000) return (v / 1_000).toFixed(2) + 'K';
  return v.toFixed(2);
}

export class ChartPane {
  constructor(paneIndex, parentEl, { onCrosshairMove, onScaleWidth } = {}) {
    this.paneIndex = paneIndex;
    this.onCrosshairMove = onCrosshairMove;
    this.onScaleWidth = onScaleWidth;
    this.config = store.settings.panes[paneIndex];
    this.symbol = this.config.symbol || 'BTCUSDT';
    this.interval = this.config.interval || '15m';
    this.pricePrecision = 2;

    this.candles = [];
    this.candleMap = new Map();
    this.rsiData = [];
    this.isLoadingMore = false;
    this.reachedGenesis = false;
    this.unsubWs = null;
    this.loadToken = 0;
    this._saveScaleTimer = null;
    this._isRestoringScale = false;
    this._hasLoadedOnce = false;
    this._lastCommittedScale = null;

    this._buildDom(parentEl);
    this._initChart();
    this.drawingLayer = new DrawingLayer(this);
    this.unsubScaleUndo = store.subscribeScaleUndo((idx, snapshot) => {
      if (idx === this.paneIndex) this.restoreScaleSnapshot(snapshot);
    });
    this._bindResize();
    this.loadData(this.symbol, this.interval, { isInitial: true });
  }

  _buildDom(parentEl) {
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'chart-pane';
    this.rootEl.dataset.paneIndex = String(this.paneIndex);

    this.rootEl.addEventListener('pointerdown', () => {
      store.setActivePaneIndex(this.paneIndex);
    });

    // Floating legend (TradingView style top-left inside pane)
    this.legendEl = document.createElement('div');
    this.legendEl.className = 'pane-legend';
    this.legendEl.innerHTML = `
      <div class="legend-row legend-main">
        <span class="legend-symbol">${this.symbol}</span>
        <span class="legend-tf"></span>
        <span class="legend-ohlc"></span>
      </div>
      <div class="legend-ind-list">
        <div class="legend-row legend-ind" data-ind="volume">
          <span class="legend-ind-name">Vol</span>
          <span class="legend-ind-val" data-val="volume">-</span>
          <button class="legend-eye" data-toggle="volume" title="Toggle Volume">👁</button>
        </div>
        <div class="legend-row legend-ind" data-ind="rsi">
          <span class="legend-ind-name">RSI (<span data-rsi-period>14</span>)</span>
          <span class="legend-ind-val rsi-val" data-val="rsi">-</span>
          <button class="legend-eye" data-toggle="rsi" title="Toggle RSI">👁</button>
        </div>
      </div>
      <button class="legend-collapse-btn" title="Collapse / Expand Indicators">
        <svg class="legend-collapse-arrow" viewBox="0 0 12 12" width="10" height="10"><path d="M2.5 7.5L6 4l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span class="legend-collapse-count"></span>
      </button>
    `;

    this.legendEl.querySelector('[data-toggle="volume"]').addEventListener('click', (e) => {
      e.stopPropagation();
      store.updatePane(this.paneIndex, { showVolume: !this.config.showVolume });
    });

    this.legendEl.querySelector('[data-toggle="rsi"]').addEventListener('click', (e) => {
      e.stopPropagation();
      store.updatePane(this.paneIndex, { showRsi: !this.config.showRsi });
    });

    this.legendEl.querySelector('.legend-collapse-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      e.currentTarget.blur();
      store.updatePane(this.paneIndex, { indicatorsCollapsed: !this.config.indicatorsCollapsed });
    });

    this.loadingBadge = document.createElement('div');
    this.loadingBadge.className = 'pane-loading-badge hidden';
    this.loadingBadge.textContent = 'Loading historical data...';

    this.chartHost = document.createElement('div');
    this.chartHost.className = 'chart-host';

    this.rootEl.appendChild(this.chartHost);
    this.rootEl.appendChild(this.legendEl);
    this.rootEl.appendChild(this.loadingBadge);
    parentEl.appendChild(this.rootEl);
  }

  _initChart() {
    this._appliedTheme = store.settings.theme || 'dark';
    this._appliedShowGrid = Boolean(store.settings.showGrid);
    const themeOpts = getChartThemeOptions(this._appliedTheme, this._appliedShowGrid);

    this.chart = LWC.createChart(this.chartHost, {
      ...themeOpts,
      rightPriceScale: {
        ...themeOpts.rightPriceScale,
        scaleMargins: { top: 0.08, bottom: this.config.showVolume ? 0.2 : 0.08 },
        mode: this.config.logScale ? LWC.PriceScaleMode.Logarithmic : LWC.PriceScaleMode.Normal,
        autoScale: this.config.autoScale !== false,
      },
      timeScale: {
        ...themeOpts.timeScale,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: this.config.rightOffset ?? 12,
        barSpacing: this.config.barSpacing ?? 8,
        minBarSpacing: 1,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        axisPressedMouseMove: true,
        mouseWheel: true,
        pinch: true,
      },
    });

    // Main Candlestick series (Pane 0)
    this.candleSeries = this.chart.addSeries(
      LWC.CandlestickSeries,
      {
        upColor: '#26a69a',
        downColor: '#ef5350',
        borderUpColor: '#26a69a',
        borderDownColor: '#ef5350',
        wickUpColor: '#26a69a',
        wickDownColor: '#ef5350',
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      },
      0
    );

    // Volume Histogram series (Pane 0 bottom overlay)
    this.volumeSeries = this.chart.addSeries(
      LWC.HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        lastValueVisible: false,
        priceLineVisible: false,
        visible: this.config.showVolume,
      },
      0
    );

    this.chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
      visible: false,
    });

    this.rsiSeries = null;
    if (this.config.showRsi) {
      this._createRsiSeries();
    }

    // Re-render drawings smoothly on any pan/zoom/scale change & persist scale
    this.chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      this.drawingLayer?.requestRender();
      if (this._hasLoadedOnce && !this._isRestoringScale) {
        this._scheduleSaveScale();
      }
      if (range && range.from < 80 && !this._isRestoringScale) {
        this._loadMoreHistory();
      }
    });

    // Crosshair hover readout & multi-pane sync
    this.chart.subscribeCrosshairMove((param) => {
      if (!param || !param.time) {
        this._updateLegend(this.candles[this.candles.length - 1]);
        if (this.onCrosshairMove && !this._isSyncingCrosshair) {
          this.onCrosshairMove(this.paneIndex, null);
        }
        return;
      }
      const c = this.candleMap.get(param.time);
      if (c) this._updateLegend(c);
      if (this.onCrosshairMove && !this._isSyncingCrosshair) {
        this.onCrosshairMove(this.paneIndex, param.time);
      }
    });

    // Mouse wheel on right price scale -> smoothly zoom vertical price axis (capture phase)
    this.chartHost.addEventListener('wheel', (e) => {
      const bounds = this.drawingLayer?.getPlotBounds();
      if (bounds) {
        const rect = this.chartHost.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        if (x >= bounds.plotWidth && y >= 0 && y <= bounds.plotHeight) {
          e.preventDefault();
          e.stopPropagation();
          this._zoomPriceScaleByWheel(e.deltaY);
          return;
        }
      }
      this.drawingLayer?.requestRender();
      if (this._hasLoadedOnce && !this._isRestoringScale) this._scheduleSaveScale();
    }, { capture: true, passive: false });
    this.chartHost.addEventListener('pointermove', (e) => {
      if (e.buttons > 0) this.drawingLayer?.requestRender();
    });
    this.chartHost.addEventListener('pointerup', () => {
      this.drawingLayer?.requestRender();
      if (this._hasLoadedOnce && !this._isRestoringScale) this._scheduleSaveScale();
    });
    this.chartHost.addEventListener('dblclick', () => {
      setTimeout(() => {
        this.drawingLayer?.requestRender();
        if (this._hasLoadedOnce && !this._isRestoringScale) this._scheduleSaveScale();
      }, 50);
    });
  }

  _zoomPriceScaleByWheel(deltaY) {
    if (!this.chart || !this.candles.length) return;
    try {
      const ps = this.chart.priceScale('right');
      const range = ps.getVisibleRange();
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) {
        return;
      }

      // Wheel up (deltaY < 0) zooms IN (tighter vertical range); wheel down zooms OUT
      const factor = deltaY < 0 ? 0.88 : 1.136;
      let newFrom;
      let newTo;

      if (this.config.logScale && range.from > 0 && range.to > 0) {
        const logFrom = Math.log(range.from);
        const logTo = Math.log(range.to);
        const logMid = (logFrom + logTo) / 2;
        const logHalf = ((logTo - logFrom) / 2) * factor;
        newFrom = Math.exp(logMid - logHalf);
        newTo = Math.exp(logMid + logHalf);
      } else {
        const mid = (range.from + range.to) / 2;
        const half = ((range.to - range.from) / 2) * factor;
        newFrom = mid - half;
        newTo = mid + half;
      }

      ps.applyOptions({ autoScale: false });
      ps.setVisibleRange({ from: newFrom, to: newTo });
      this.drawingLayer?.requestRender();
      if (this._hasLoadedOnce && !this._isRestoringScale) {
        this._scheduleSaveScale();
      }
    } catch {}
  }

  getPriceScaleWidth() {
    try {
      const w = this.chart?.priceScale('right')?.width();
      return w && w > 20 ? Math.round(w) : 72;
    } catch {
      return 72;
    }
  }

  _notifyScaleWidth() {
    if (this.onScaleWidth) {
      requestAnimationFrame(() => this.onScaleWidth(this.paneIndex, this.getPriceScaleWidth()));
    }
  }

  _scheduleSaveScale() {
    if (this._saveScaleTimer) clearTimeout(this._saveScaleTimer);
    this._saveScaleTimer = setTimeout(() => {
      this._saveScaleTimer = null;
      this._saveScaleNow(true);
    }, 220);
  }

  _captureScaleSnapshot() {
    if (!this.chart || !this.candles.length) return null;
    try {
      const ts = this.chart.timeScale();
      const tsOpts = ts.options();
      const scrollPos = ts.scrollPosition();
      const ps = this.chart.priceScale('right');
      const psOpts = ps.options();
      const autoScale = psOpts.autoScale !== false;
      const priceRange = !autoScale ? ps.getVisibleRange() : null;

      const snap = {
        barSpacing: Number(tsOpts.barSpacing.toFixed(3)),
        scrollPosition: Number.isFinite(scrollPos) ? Number(scrollPos.toFixed(2)) : 12,
        autoScale,
        priceRange: priceRange && Number.isFinite(priceRange.from) && Number.isFinite(priceRange.to)
          ? { from: priceRange.from, to: priceRange.to }
          : null,
        logScale: Boolean(this.config.logScale),
        rsiHeight: this.config.rsiHeight || 125,
      };

      const panes = this.chart.panes();
      if (panes[1] && typeof panes[1].getHeight === 'function') {
        const h = Math.round(panes[1].getHeight());
        if (h >= 40) snap.rsiHeight = h;
      }
      return snap;
    } catch {
      return null;
    }
  }

  _scaleChanged(a, b) {
    if (!a || !b) return false;
    if (Math.abs((a.barSpacing ?? 8) - (b.barSpacing ?? 8)) > 0.05) return true;
    if (Math.abs((a.scrollPosition ?? 12) - (b.scrollPosition ?? 12)) > 0.4) return true;
    if (Boolean(a.autoScale) !== Boolean(b.autoScale)) return true;
    if (Boolean(a.logScale) !== Boolean(b.logScale)) return true;
    if (Math.abs((a.rsiHeight || 125) - (b.rsiHeight || 125)) >= 2) return true;
    if (!a.autoScale && !b.autoScale && a.priceRange && b.priceRange) {
      const span = Math.abs(a.priceRange.to - a.priceRange.from) || 1;
      if (
        Math.abs(a.priceRange.from - b.priceRange.from) / span > 0.002 ||
        Math.abs(a.priceRange.to - b.priceRange.to) / span > 0.002
      ) {
        return true;
      }
    }
    return false;
  }

  _saveScaleNow(recordUndo = true) {
    const snap = this._captureScaleSnapshot();
    if (!snap) return;

    if (recordUndo && this._lastCommittedScale && this._scaleChanged(this._lastCommittedScale, snap)) {
      store.pushScaleUndo(this.paneIndex, this._lastCommittedScale);
    }
    this._lastCommittedScale = snap;
    this.config = { ...this.config, ...snap };
    store.savePaneScale(this.paneIndex, snap);
  }

  _applySavedScale(preservedScrollPos = null) {
    if (!this.chart) return;
    this._isRestoringScale = true;
    try {
      const barSpacing = this.config.barSpacing ?? 8;
      const ts = this.chart.timeScale();
      ts.applyOptions({ barSpacing });

      const targetPos = preservedScrollPos !== null
        ? preservedScrollPos
        : (Number.isFinite(this.config.scrollPosition) ? this.config.scrollPosition : (this.config.rightOffset ?? 12));
      ts.scrollToPosition(targetPos, false);

      const ps = this.chart.priceScale('right');
      const autoScale = this.config.autoScale !== false;
      ps.applyOptions({ autoScale });
      if (!autoScale && this.config.priceRange) {
        ps.setVisibleRange(this.config.priceRange);
      }
    } catch {}
    setTimeout(() => {
      this._isRestoringScale = false;
      this._lastCommittedScale = this._captureScaleSnapshot();
      this.drawingLayer?.requestRender();
    }, 60);
  }

  restoreScaleSnapshot(snapshot) {
    if (!this.chart || !snapshot) return;
    if (this._saveScaleTimer) {
      clearTimeout(this._saveScaleTimer);
      this._saveScaleTimer = null;
    }
    this._isRestoringScale = true;
    this.config = { ...this.config, ...snapshot };
    try {
      const ts = this.chart.timeScale();
      if (Number.isFinite(snapshot.barSpacing)) {
        ts.applyOptions({ barSpacing: snapshot.barSpacing });
      }
      if (Number.isFinite(snapshot.scrollPosition)) {
        ts.scrollToPosition(snapshot.scrollPosition, false);
      }

      const ps = this.chart.priceScale('right');
      ps.applyOptions({
        mode: snapshot.logScale ? LWC.PriceScaleMode.Logarithmic : LWC.PriceScaleMode.Normal,
        autoScale: snapshot.autoScale !== false,
      });
      if (snapshot.autoScale === false && snapshot.priceRange) {
        ps.setVisibleRange(snapshot.priceRange);
      }

      const panes = this.chart.panes();
      if (panes[1] && typeof panes[1].setHeight === 'function' && snapshot.rsiHeight) {
        panes[1].setHeight(snapshot.rsiHeight);
      }
    } catch {}
    this._lastCommittedScale = JSON.parse(JSON.stringify(snapshot));
    setTimeout(() => {
      this._isRestoringScale = false;
      this.drawingLayer?.requestRender();
    }, 60);
  }

  _createRsiSeries() {
    if (this.rsiSeries) return;
    this.rsiSeries = this.chart.addSeries(
      LWC.LineSeries,
      {
        color: '#b388ff',
        lineWidth: 1.6,
        crosshairMarkerRadius: 3,
        crosshairMarkerBorderWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
        priceFormat: {
          type: 'custom',
          minMove: 0.01,
          formatter: () => '',
        },
        autoscaleInfoProvider: () => ({
          priceRange: { minValue: 0, maxValue: 100 },
          margins: { above: 0, below: 0 },
        }),
      },
      1
    );

    this.rsiSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.1, bottom: 0.1 },
    });

    const isLight = store.settings.theme === 'light';
    const boundColor = isLight ? 'rgba(75, 85, 99, 0.48)' : 'rgba(186, 195, 203, 0.48)';

    this.rsiTopLine = this.rsiSeries.createPriceLine({
      price: 100,
      color: boundColor,
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dashed,
      axisLabelVisible: false,
      title: '',
    });
    this.rsiMidLine = this.rsiSeries.createPriceLine({
      price: 50,
      color: isLight ? 'rgba(75, 85, 99, 0.55)' : 'rgba(186, 195, 203, 0.55)',
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dashed,
      axisLabelVisible: false,
      title: '',
    });
    this.rsiBottomLine = this.rsiSeries.createPriceLine({
      price: 0,
      color: boundColor,
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dashed,
      axisLabelVisible: false,
      title: '',
    });

    try {
      const panes = this.chart.panes();
      if (panes[1] && typeof panes[1].setHeight === 'function') {
        panes[1].setHeight(this.config.rsiHeight || 125);
      }
    } catch {}

    this._recomputeRsi();
    setTimeout(() => this.drawingLayer?.requestRender(), 50);
  }

  _removeRsiSeries() {
    if (!this.rsiSeries) return;
    try {
      this.chart.removeSeries(this.rsiSeries);
    } catch {}
    this.rsiSeries = null;
    this.rsiTopLine = null;
    this.rsiMidLine = null;
    this.rsiBottomLine = null;
    setTimeout(() => this.drawingLayer?.requestRender(), 50);
  }

  _recomputeRsi() {
    const period = this.config.rsiPeriod || 14;
    const { data, state } = computeRSIWithState(this.candles, period);
    this.rsiData = data;
    this._rsiState = state;
    this.rsiMap = new Map(this.rsiData.map((r) => [r.time, r.value]));
    if (this.rsiSeries) {
      this.rsiSeries.setData(this.rsiData);
    }
  }

  _applyPriceFormat() {
    if (!this.candleSeries) return;
    const prec = this.pricePrecision;
    const isKrw = store.settings.displayCurrency === 'KRW';
    this._appliedCurrency = store.settings.displayCurrency;
    this._appliedKrwRate = store.settings.krwRate;

    if (isKrw) {
      this.candleSeries.applyOptions({
        priceFormat: {
          type: 'custom',
          minMove: Number((1 / Math.pow(10, prec)).toFixed(prec)),
          formatter: (price) => formatDisplayPrice(price, prec),
        },
      });
    } else {
      this.candleSeries.applyOptions({
        priceFormat: {
          type: 'price',
          precision: prec,
          minMove: Number((1 / Math.pow(10, prec)).toFixed(prec)),
        },
      });
    }
    this._notifyScaleWidth();
  }

  _updatePriceFormatFromCandles(candles) {
    if (!candles || !candles.length) return;
    const latestPrice = candles[candles.length - 1].close;
    const precision = inferPricePrecision(latestPrice);
    if (
      precision !== this.pricePrecision ||
      this._appliedCurrency !== store.settings.displayCurrency ||
      this._appliedKrwRate !== store.settings.krwRate
    ) {
      this.pricePrecision = precision;
      this._applyPriceFormat();
    }
  }

  _bindResize() {
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          this.chart.applyOptions({ width: Math.floor(width), height: Math.floor(height) });
          this.drawingLayer?.requestRender();
          this._notifyScaleWidth();
        }
      }
    });
    this.resizeObserver.observe(this.chartHost);
  }

  applyConfig(newConfig, isActive) {
    const prev = this.config;
    this.config = newConfig;

    this.rootEl.classList.toggle('active', isActive);

    const newSymbol = newConfig.symbol || 'BTCUSDT';
    const tfLabel = TIMEFRAME_MAP[newConfig.interval]?.label || newConfig.interval;
    this.legendEl.querySelector('.legend-symbol').textContent = newSymbol;
    this.legendEl.querySelector('.legend-tf').textContent = tfLabel;

    // Update chart theme or grid visibility live
    const curTheme = store.settings.theme || 'dark';
    const curShowGrid = Boolean(store.settings.showGrid);
    if (this._appliedTheme !== curTheme || this._appliedShowGrid !== curShowGrid) {
      this._appliedTheme = curTheme;
      this._appliedShowGrid = curShowGrid;
      this.chart.applyOptions(getChartThemeOptions(curTheme, curShowGrid));
      const boundColor = curTheme === 'light' ? 'rgba(75, 85, 99, 0.38)' : 'rgba(186, 195, 203, 0.38)';
      if (this.rsiTopLine) this.rsiTopLine.applyOptions({ color: boundColor });
      if (this.rsiBottomLine) this.rsiBottomLine.applyOptions({ color: boundColor });
      if (this.rsiMidLine) {
        this.rsiMidLine.applyOptions({
          color: curTheme === 'light' ? 'rgba(75, 85, 99, 0.55)' : 'rgba(186, 195, 203, 0.55)',
        });
      }
      this.drawingLayer?.requestRender();
    }

    // Update price axis, legend & drawings if display currency or FX rate changed
    if (
      this._appliedCurrency !== store.settings.displayCurrency ||
      this._appliedKrwRate !== store.settings.krwRate
    ) {
      this._applyPriceFormat();
      if (this.candles.length > 0) {
        this._updateLegend(this.candles[this.candles.length - 1]);
      }
      this.drawingLayer?.requestRender();
    }
    this.legendEl.querySelector('[data-rsi-period]').textContent = String(newConfig.rsiPeriod || 14);
    this.legendEl.querySelector('[data-ind="volume"]').classList.toggle('ind-off', !newConfig.showVolume);
    this.legendEl.querySelector('[data-ind="rsi"]').classList.toggle('ind-off', !newConfig.showRsi);

    const collapsed = Boolean(newConfig.indicatorsCollapsed);
    this.legendEl.classList.toggle('ind-collapsed', collapsed);
    const collapseBtn = this.legendEl.querySelector('.legend-collapse-btn');
    if (collapseBtn) {
      const count = (newConfig.showVolume ? 1 : 0) + (newConfig.showRsi ? 1 : 0);
      collapseBtn.querySelector('.legend-collapse-count').textContent = collapsed ? String(count) : '';
      collapseBtn.title = collapsed ? 'Expand Indicators' : 'Collapse Indicators';
    }

    // Volume visibility
    if (prev.showVolume !== newConfig.showVolume) {
      this.volumeSeries.applyOptions({ visible: newConfig.showVolume });
      this.chart.priceScale('right').applyOptions({
        scaleMargins: { top: 0.08, bottom: newConfig.showVolume ? 0.2 : 0.08 },
      });
    }

    // RSI visibility or period change
    if (prev.showRsi !== newConfig.showRsi) {
      if (newConfig.showRsi) this._createRsiSeries();
      else this._removeRsiSeries();
    } else if (prev.rsiPeriod !== newConfig.rsiPeriod && newConfig.showRsi) {
      this._recomputeRsi();
    }

    // Log scale
    if (prev.logScale !== newConfig.logScale) {
      if (!this._isRestoringScale && this._lastCommittedScale) {
        store.pushScaleUndo(this.paneIndex, this._lastCommittedScale);
      }
      this.chart.priceScale('right').applyOptions({
        mode: newConfig.logScale ? LWC.PriceScaleMode.Logarithmic : LWC.PriceScaleMode.Normal,
      });
      if (!this._isRestoringScale) {
        this._lastCommittedScale = this._captureScaleSnapshot();
      }
      this.drawingLayer?.requestRender();
    }

    const symbolChanged = this.symbol !== newSymbol;
    const intervalChanged = this.interval !== newConfig.interval;

    if (symbolChanged) {
      // Different symbol has a different price scale -> reset vertical autoScale, keep horizontal barSpacing
      this.symbol = newSymbol;
      this.interval = newConfig.interval;
      this.config = { ...this.config, autoScale: true, priceRange: null };
      store.savePaneScale(this.paneIndex, { autoScale: true, priceRange: null });
      this.loadData(this.symbol, this.interval, { resetVertical: true });
    } else if (intervalChanged) {
      this.interval = newConfig.interval;
      this.loadData(this.symbol, this.interval, { resetVertical: false });
    }
  }

  fitContent() {
    if (this._lastCommittedScale) {
      store.pushScaleUndo(this.paneIndex, this._lastCommittedScale);
    }
    this.chart.priceScale('right').applyOptions({ autoScale: true });
    this.chart.timeScale().scrollToRealTime();
    const scrollPos = this.chart.timeScale().scrollPosition();
    this.config = { ...this.config, autoScale: true, priceRange: null, scrollPosition: scrollPos };
    store.savePaneScale(this.paneIndex, { autoScale: true, priceRange: null, scrollPosition: scrollPos });
    this._lastCommittedScale = this._captureScaleSnapshot();
    this.drawingLayer?.requestRender();
  }

  syncCrosshairToTime(time) {
    this._isSyncingCrosshair = true;
    try {
      if (time === null || !this.candles.length) {
        this.chart.clearCrosshairPosition();
        this.drawingLayer?.setSyncedCrosshair(null);
        return;
      }
      let target = this.candleMap.get(time);
      if (!target) {
        let lo = 0;
        let hi = this.candles.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (this.candles[mid].time <= time) lo = mid;
          else hi = mid - 1;
        }
        target = this.candles[lo];
      }
      if (target) {
        this.chart.setCrosshairPosition(target.close, target.time, this.candleSeries);
        const sx = this.drawingLayer?.timeToX(target.time);
        const sy = this.drawingLayer?.priceToY(target.close);
        this.drawingLayer?.setSyncedCrosshair(sx !== null && sy !== null ? { x: sx, y: sy } : null);
        this._updateLegend(target);
      }
    } catch {
      // Ignore if time is outside visible range
    } finally {
      this._isSyncingCrosshair = false;
    }
  }

  async loadData(symbol, interval, { isInitial = false, resetVertical = false } = {}) {
    const token = ++this.loadToken;
    this.symbol = symbol;
    this.interval = interval;
    this.reachedGenesis = false;
    this.isLoadingMore = false;

    if (this.unsubWs) {
      this.unsubWs();
      this.unsubWs = null;
    }

    // Preserve exact current horizontal scroll position & zoom (no jumping to home!)
    let preservedScrollPos = null;
    if (this._hasLoadedOnce && !isInitial) {
      this._saveScaleNow(false);
      try {
        preservedScrollPos = this.chart.timeScale().scrollPosition();
      } catch {}
    }
    if (resetVertical) {
      this.config = { ...this.config, autoScale: true, priceRange: null };
    }

    const tfLabel = TIMEFRAME_MAP[interval]?.label || interval;
    this.legendEl.querySelector('.legend-symbol').textContent = symbol;
    this.legendEl.querySelector('.legend-tf').textContent = tfLabel;

    // 1. Subscribe to live Binance WebSocket IMMEDIATELY (zero wait for REST/IDB!)
    const bufferedLive = [];
    let dataReady = false;
    this.unsubWs = klineStream.subscribe(symbol, interval, (liveCandle) => {
      if (token !== this.loadToken) return;
      if (!dataReady) {
        bufferedLive.push(liveCandle);
        return;
      }
      this._onLiveCandle(liveCandle);
    });

    // 2. Synchronous 0ms memory cache hit!
    let cached = getMemoryCachedCandles(symbol, interval);
    if (cached && cached.length > 0) {
      this._setCandles(cached, preservedScrollPos);
      dataReady = true;
    } else {
      this._setLoading(true, 'Loading data...');
      cached = await loadCachedCandles(symbol, interval);
      if (token !== this.loadToken) return;
      if (cached.length > 0) {
        this._setCandles(cached, preservedScrollPos);
        dataReady = true;
        this._setLoading(false);
      }
    }

    // 3. Smart delta REST fetch: only request missing tail candles if cache is recent!
    const intervalSec = TIMEFRAME_MAP[interval]?.seconds || 900;
    let fetchLimit = 1000;
    if (cached && cached.length > 0) {
      const lastCachedTime = cached[cached.length - 1].time;
      const nowSec = Math.floor(Date.now() / 1000);
      const missingBars = Math.ceil(Math.max(0, nowSec - lastCachedTime) / intervalSec);
      if (missingBars < 900) {
        fetchLimit = Math.max(5, Math.min(1000, missingBars + 6));
      }
    }

    try {
      const fresh = await fetchKlines(symbol, interval, { limit: fetchLimit });
      if (token !== this.loadToken) return;

      let merged;
      if (cached && cached.length > 0 && cached[cached.length - 1].time >= fresh[0].time) {
        merged = mergeCandles(cached, fresh);
      } else {
        merged = fresh;
      }

      if (bufferedLive.length > 0) {
        merged = mergeCandles(merged, bufferedLive);
        bufferedLive.length = 0;
      }

      // Preserve current scroll position seamlessly across the tail sync
      let currentPos = preservedScrollPos;
      if (dataReady) {
        try {
          currentPos = this.chart.timeScale().scrollPosition();
        } catch {}
      }
      this._setCandles(merged, currentPos);
      dataReady = true;
      saveCachedCandles(symbol, interval, merged);
    } catch (err) {
      console.error('Failed to fetch klines:', err);
      dataReady = true;
    } finally {
      if (token === this.loadToken) this._setLoading(false);
    }
  }

  async _loadMoreHistory() {
    if (this.isLoadingMore || this.reachedGenesis || !this.candles.length) return;
    this.isLoadingMore = true;
    const token = this.loadToken;
    const oldestTime = this.candles[0].time;
    this._setLoading(true, 'Loading historical data...');

    try {
      const older = await fetchKlines(this.symbol, this.interval, {
        limit: 1000,
        endTime: oldestTime * 1000 - 1,
      });
      if (token !== this.loadToken) return;

      if (!older.length) {
        this.reachedGenesis = true;
        this._setLoading(false);
        return;
      }

      const prevRange = this.chart.timeScale().getVisibleLogicalRange();
      const prevLen = this.candles.length;
      const merged = mergeCandles(older, this.candles);
      const addedCount = merged.length - prevLen;

      if (addedCount <= 0) {
        this.reachedGenesis = true;
        return;
      }

      this._isRestoringScale = true;
      this.candles = merged;
      this.candleMap = new Map(merged.map((c) => [c.time, c]));
      this.candleSeries.setData(merged);
      this.volumeSeries.setData(toVolumeSeriesData(merged));
      this._recomputeRsi();

      if (prevRange) {
        this.chart.timeScale().setVisibleLogicalRange({
          from: prevRange.from + addedCount,
          to: prevRange.to + addedCount,
        });
      }
      this._isRestoringScale = false;
      this.drawingLayer?.requestRender();

      saveCachedCandles(this.symbol, this.interval, merged);
    } catch (err) {
      console.warn('Backfill error:', err);
    } finally {
      if (token === this.loadToken) {
        this.isLoadingMore = false;
        this._setLoading(false);
      }
    }
  }

  _setCandles(candles, preservedScrollPos = null) {
    this.candles = candles;
    this.candleMap = new Map(candles.map((c) => [c.time, c]));
    this._updatePriceFormatFromCandles(candles);

    this._isRestoringScale = true;
    this.candleSeries.setData(candles);
    this.volumeSeries.setData(toVolumeSeriesData(candles));
    this._recomputeRsi();

    if (candles.length > 0) {
      this._hasLoadedOnce = true;
      this._applySavedScale(preservedScrollPos);
    } else {
      this._isRestoringScale = false;
    }

    this._updateLegend(candles[candles.length - 1]);
    this.drawingLayer?.requestRender();
    this._notifyScaleWidth();
  }

  _onLiveCandle(c) {
    const last = this.candles[this.candles.length - 1];
    if (!last) {
      this._setCandles([c]);
      return;
    }

    if (c.time === last.time) {
      this.candles[this.candles.length - 1] = c;
    } else if (c.time > last.time) {
      this.candles.push(c);
    } else {
      return;
    }
    this.candleMap.set(c.time, c);

    this.candleSeries.update(c);
    this.volumeSeries.update(toSingleVolumePoint(c));

    // O(1) incremental RSI live update (zero full-array recomputation per tick!)
    if (this.rsiSeries && this._rsiState) {
      const rsiPt = updateRSIIncremental(this._rsiState, c);
      if (rsiPt) {
        this.rsiMap.set(rsiPt.time, rsiPt.value);
        this.rsiSeries.update(rsiPt);
      }
    } else if (this.rsiSeries && this.candles.length > (this.config.rsiPeriod || 14)) {
      this._recomputeRsi();
    }

    this._updateLegend(c);
    this.drawingLayer?.requestRender();
  }

  _updateLegend(c) {
    if (!c) return;
    const isUp = c.close >= c.open;
    const cls = isUp ? 'up' : 'down';
    const pct = c.open ? ((c.close - c.open) / c.open) * 100 : 0;
    const sign = pct >= 0 ? '+' : '';
    const d = this.pricePrecision;

    this.legendEl.querySelector('.legend-ohlc').innerHTML = `
      <span class="ohlc-k">O</span><span class="ohlc-v ${cls}">${formatDisplayPrice(c.open, d)}</span>
      <span class="ohlc-k">H</span><span class="ohlc-v ${cls}">${formatDisplayPrice(c.high, d)}</span>
      <span class="ohlc-k">L</span><span class="ohlc-v ${cls}">${formatDisplayPrice(c.low, d)}</span>
      <span class="ohlc-k">C</span><span class="ohlc-v ${cls}">${formatDisplayPrice(c.close, d)} (${sign}${pct.toFixed(2)}%)</span>
    `;
    this.legendEl.querySelector('[data-val="volume"]').textContent = formatVol(c.volume);

    const rsiVal = this.rsiMap?.get(c.time);
    this.legendEl.querySelector('[data-val="rsi"]').textContent =
      rsiVal !== undefined ? rsiVal.toFixed(2) : '-';
  }

  _setLoading(show, text = '') {
    this.loadingBadge.classList.toggle('hidden', !show);
    if (text) this.loadingBadge.textContent = text;
  }

  destroy() {
    if (this._saveScaleTimer) clearTimeout(this._saveScaleTimer);
    if (this._hasLoadedOnce) this._saveScaleNow(false);
    this.loadToken++;
    if (this.unsubWs) this.unsubWs();
    this.unsubScaleUndo?.();
    this.resizeObserver?.disconnect();
    this.drawingLayer?.destroy();
    this.chart?.remove();
    this.rootEl?.remove();
  }
}
