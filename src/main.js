// Main application controller for Multi-Symbol TradingView-style local chart

import { store, createId, TIMEFRAMES, TIMEFRAME_MAP, COLOR_PRESETS, formatDisplayPrice } from './store.js';
import { subscribeTicker24h, klineStream, fetchBinanceMarketList, fetchUsdKrwRate } from './binanceApi.js';
import { ChartPane, inferPricePrecision, inferCurrencyUnit } from './chartPane.js';
import { initCustomCursor, setCursorTheme } from './customCursor.js';

const chartGridEl = document.getElementById('chart-grid');
const tfBarEl = document.getElementById('tf-bar');
const layoutBarEl = document.getElementById('layout-bar');
const toolBarEl = document.getElementById('drawing-toolbar');
const toolFlyoutEl = document.getElementById('tool-flyout');
const propBarEl = document.getElementById('drawing-prop-bar');

// Symbol picker & live ticker elements
const symbolPickerBtn = document.getElementById('symbol-picker-btn');
const symbolNameEl = document.getElementById('symbol-name');
const exchangeBadgeEl = document.getElementById('exchange-badge');
const tickerPriceEl = document.getElementById('ticker-price');
const tickerChangeEl = document.getElementById('ticker-change');
const tickerRangeEl = document.getElementById('ticker-range');
const wsDotEl = document.getElementById('ws-dot');

// Symbol search modal elements
const symbolModalEl = document.getElementById('symbol-modal');
const symbolModalBackdrop = document.getElementById('symbol-modal-backdrop');
const symbolModalClose = document.getElementById('symbol-modal-close');
const symbolSearchInput = document.getElementById('symbol-search-input');
const symbolTabsEl = document.getElementById('symbol-tabs');
const symbolListEl = document.getElementById('symbol-list');

// Indicator & scale controls
const btnVolEl = document.getElementById('btn-ind-vol');
const btnRsiEl = document.getElementById('btn-ind-rsi');
const btnSyncEl = document.getElementById('btn-sync');
const btnLogEl = document.getElementById('btn-log');
const btnFitEl = document.getElementById('btn-fit');
const btnGridEl = document.getElementById('btn-grid');
const btnThemeEl = document.getElementById('btn-theme');
const btnAboutEl = document.getElementById('btn-about');
const btnCurrencyEl = document.getElementById('btn-currency');
const currencyLabelEl = document.getElementById('currency-label');
const currencyPopupEl = document.getElementById('currency-popup');

// About modal elements
const aboutModalEl = document.getElementById('about-modal');
const aboutModalBackdrop = document.getElementById('about-modal-backdrop');
const aboutModalClose = document.getElementById('about-modal-close');

const ICON_SUN = '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2.2M12 19.3v2.2M4.7 4.7l1.6 1.6M17.7 17.7l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.7 19.3l1.6-1.6M17.7 6.3l1.6-1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_MOON = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

// Active ChartPane instances
let panes = [];
let currentLayout = null;
let currentTickerSymbol = null;
let unsubTicker = null;
let lastTickerData = null;

function renderHeaderTicker(t) {
  if (!t) return;
  const prec = inferPricePrecision(t.price);
  const isKrw = store.settings.displayCurrency === 'KRW';
  const prefix = isKrw ? '₩' : '';
  const priceStr = prefix + formatDisplayPrice(t.price, prec);
  const sign = t.changePercent >= 0 ? '+' : '';
  const isUp = t.changePercent >= 0;

  tickerPriceEl.textContent = priceStr;
  tickerPriceEl.className = `ticker-price ${isUp ? 'up' : 'down'}`;

  tickerChangeEl.textContent = `${sign}${t.changePercent.toFixed(2)}%`;
  tickerChangeEl.className = `ticker-change ${isUp ? 'up' : 'down'}`;

  const rangePrec = prec > 2 ? prec : 0;
  tickerRangeEl.textContent = `24h H ${prefix}${formatDisplayPrice(t.high24h, rangePrec)} / L ${prefix}${formatDisplayPrice(t.low24h, rangePrec)}`;

  document.title = `${priceStr} | ${t.symbol} · PulsePlot`;
}

function handleCrosshairSync(sourceIndex, time) {
  if (!store.settings.syncCrosshair || panes.length <= 1) return;
  for (const p of panes) {
    if (p.paneIndex !== sourceIndex) {
      p.syncCrosshairToTime(time);
    }
  }
}

function syncCurrencyButtonWidth() {
  if (!btnCurrencyEl || panes.length === 0) return;
  const layout = store.settings.layout;
  const rightPaneIdx = (layout === '2h' || layout === '4') && panes[1] ? 1 : 0;
  const rightPane = panes[rightPaneIdx];
  if (!rightPane) return;
  const bounds = rightPane.drawingLayer?.getPlotBounds();
  const w = bounds ? Math.round(bounds.width - bounds.plotWidth) : rightPane.getPriceScaleWidth();
  const wrap = btnCurrencyEl.parentElement;
  if (wrap && w > 20) {
    wrap.style.width = `${w}px`;
  }
}

function rebuildLayoutIfNeeded() {
  const layout = store.settings.layout;
  const targetCount = layout === '1' ? 1 : layout === '4' ? 4 : 2;

  if (currentLayout !== layout) {
    currentLayout = layout;
    chartGridEl.className = `chart-grid layout-${layout}`;

    while (panes.length > targetCount) {
      const removed = panes.pop();
      removed.destroy();
    }
    while (panes.length < targetCount) {
      const idx = panes.length;
      panes.push(
        new ChartPane(idx, chartGridEl, {
          onCrosshairMove: handleCrosshairSync,
          onScaleWidth: () => syncCurrencyButtonWidth(),
        })
      );
    }
  }

  for (const p of panes) {
    const cfg = store.settings.panes[p.paneIndex];
    const isActive = p.paneIndex === store.settings.activePaneIndex;
    p.applyConfig(cfg, isActive);
  }
  syncCurrencyButtonWidth();
}

function ensureHeaderTicker(symbol) {
  const sym = (symbol || 'BTCUSDT').toUpperCase();
  if (currentTickerSymbol === sym && unsubTicker) {
    if (lastTickerData) renderHeaderTicker(lastTickerData);
    return;
  }
  currentTickerSymbol = sym;
  lastTickerData = null;

  if (unsubTicker) {
    unsubTicker();
    unsubTicker = null;
  }

  tickerPriceEl.textContent = '-';
  tickerChangeEl.textContent = '-';
  tickerRangeEl.textContent = '';

  unsubTicker = subscribeTicker24h(sym, (t) => {
    if (t.symbol !== currentTickerSymbol) return;
    lastTickerData = t;
    renderHeaderTicker(t);
  });
}

// ===== Symbol Search Modal =====
let marketCatalog = [];
let activeCategory = 'all';
let filteredSymbols = [];
let highlightedIdx = 0;

function isSymbolModalOpen() {
  return !symbolModalEl.classList.contains('hidden');
}

async function openSymbolModal() {
  symbolModalEl.classList.remove('hidden');
  symbolSearchInput.value = '';
  highlightedIdx = 0;
  symbolSearchInput.focus();

  if (marketCatalog.length === 0) {
    symbolListEl.innerHTML = '<div class="symbol-empty">Loading Binance markets...</div>';
  }
  try {
    marketCatalog = await fetchBinanceMarketList();
    renderSymbolList();
  } catch (err) {
    symbolListEl.innerHTML = `<div class="symbol-empty">Failed to load symbols.<br/>${err.message}</div>`;
  }
}

function closeSymbolModal() {
  symbolModalEl.classList.add('hidden');
}

function selectSymbolItem(item) {
  store.updateActivePane({ symbol: item.symbol, market: item.market || 'BINANCE' });
  closeSymbolModal();
}

function renderSymbolList() {
  const q = symbolSearchInput.value.trim().toUpperCase();

  if (activeCategory === 'us') {
    filteredSymbols = [];
    symbolListEl.innerHTML = '<div class="symbol-empty">US Stocks market feed is ready to be connected.<br/>Switch to <b>Crypto (Binance)</b> or <b>All</b> to trade live symbols.</div>';
    return;
  }
  if (activeCategory === 'kr') {
    filteredSymbols = [];
    symbolListEl.innerHTML = '<div class="symbol-empty">KR Stocks market feed is ready to be connected.<br/>Switch to <b>Crypto (Binance)</b> or <b>All</b> to trade live symbols.</div>';
    return;
  }

  filteredSymbols = marketCatalog.filter((item) => {
    if (activeCategory !== 'all' && item.category !== activeCategory) return false;
    if (!q) return true;
    return item.symbol.includes(q) || item.baseAsset.includes(q);
  }).slice(0, 120);

  if (highlightedIdx >= filteredSymbols.length) highlightedIdx = 0;

  if (filteredSymbols.length === 0) {
    symbolListEl.innerHTML = '<div class="symbol-empty">No matching symbols found.</div>';
    return;
  }

  const currentSym = store.getActiveSymbol();
  const isKrw = store.settings.displayCurrency === 'KRW';
  symbolListEl.innerHTML = filteredSymbols
    .map((item, idx) => {
      const prec = inferPricePrecision(item.price);
      const priceStr = (isKrw ? '₩' : '') + formatDisplayPrice(item.price, prec);
      const isUp = item.changePercent >= 0;
      const sign = isUp ? '+' : '';
      const cls = [
        'symbol-row',
        idx === highlightedIdx ? 'highlighted' : '',
        item.symbol === currentSym ? 'current' : '',
      ].filter(Boolean).join(' ');

      return `
        <div class="${cls}" data-idx="${idx}">
          <div class="symbol-row-left">
            <span class="symbol-row-ticker">${item.symbol}</span>
            <span class="symbol-row-pair">${item.baseAsset} / ${item.quoteAsset}</span>
            <span class="exchange-badge">${item.market}</span>
          </div>
          <div class="symbol-row-right">
            <span class="symbol-row-price">${priceStr}</span>
            <span class="symbol-row-chg ${isUp ? 'up' : 'down'}">${sign}${item.changePercent.toFixed(2)}%</span>
          </div>
        </div>
      `;
    })
    .join('');

  symbolListEl.querySelectorAll('.symbol-row').forEach((row) => {
    row.addEventListener('click', () => {
      const idx = Number(row.dataset.idx);
      const item = filteredSymbols[idx];
      if (item) selectSymbolItem(item);
    });
  });
}

function initSymbolModal() {
  symbolPickerBtn.addEventListener('click', openSymbolModal);
  symbolModalBackdrop.addEventListener('click', closeSymbolModal);
  symbolModalClose.addEventListener('click', closeSymbolModal);

  symbolSearchInput.addEventListener('input', () => {
    highlightedIdx = 0;
    renderSymbolList();
  });

  symbolSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSymbolModal();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredSymbols.length > 0) {
        highlightedIdx = (highlightedIdx + 1) % filteredSymbols.length;
        renderSymbolList();
        symbolListEl.querySelector('.symbol-row.highlighted')?.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredSymbols.length > 0) {
        highlightedIdx = (highlightedIdx - 1 + filteredSymbols.length) % filteredSymbols.length;
        renderSymbolList();
        symbolListEl.querySelector('.symbol-row.highlighted')?.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = filteredSymbols[highlightedIdx];
      if (item) selectSymbolItem(item);
    }
  });

  symbolTabsEl.querySelectorAll('.symbol-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeCategory = tab.dataset.cat;
      highlightedIdx = 0;
      symbolTabsEl.querySelectorAll('.symbol-tab').forEach((t) => {
        t.classList.toggle('active', t.dataset.cat === activeCategory);
      });
      renderSymbolList();
    });
  });
}

// Build Timeframe buttons
function initTimeframeBar() {
  tfBarEl.innerHTML = '';
  for (const tf of TIMEFRAMES) {
    const btn = document.createElement('button');
    btn.className = 'tf-btn';
    btn.dataset.tf = tf.id;
    btn.textContent = tf.label;
    btn.title = `${tf.label} interval`;
    btn.addEventListener('click', () => {
      store.updateActivePane({ interval: tf.id });
    });
    tfBarEl.appendChild(btn);
  }
}

// Build Layout buttons
function initLayoutBar() {
  layoutBarEl.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setLayout(btn.dataset.layout);
    });
  });
}

const TOOL_GROUPS = {
  lines: [
    {
      id: 'trendline',
      label: 'Trendline',
      key: 'T',
      svg: '<svg viewBox="0 0 24 24" width="18" height="18"><line x1="4" y1="19" x2="20" y2="5" stroke="currentColor" stroke-width="1.8"/><circle cx="4" cy="19" r="2" fill="currentColor"/><circle cx="20" cy="5" r="2" fill="currentColor"/></svg>',
    },
    {
      id: 'polyline',
      label: 'Polyline',
      key: 'P',
      svg: '<svg viewBox="0 0 24 24" width="18" height="18"><polyline points="3,18 9,8 15,15 21,5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="3" cy="18" r="1.8" fill="currentColor"/><circle cx="9" cy="8" r="1.8" fill="currentColor"/><circle cx="15" cy="15" r="1.8" fill="currentColor"/><circle cx="21" cy="5" r="1.8" fill="currentColor"/></svg>',
    },
    {
      id: 'hline',
      label: 'Horizontal Line',
      key: 'H',
      svg: '<svg viewBox="0 0 24 24" width="18" height="18"><line x1="3" y1="12" x2="21" y2="12" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/></svg>',
    },
  ],
  channels: [
    {
      id: 'channel',
      label: 'Parallel Channel',
      key: 'K',
      svg: '<svg viewBox="0 0 24 24" width="18" height="18"><line x1="3" y1="15" x2="17" y2="5" stroke="currentColor" stroke-width="1.7"/><line x1="7" y1="19" x2="21" y2="9" stroke="currentColor" stroke-width="1.7"/></svg>',
    },
    {
      id: 'hchannel',
      label: 'Horizontal Channel',
      key: 'G',
      svg: '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="3" y="7" width="18" height="10" fill="currentColor" opacity="0.14"/><line x1="3" y1="7" x2="21" y2="7" stroke="currentColor" stroke-width="1.7"/><line x1="3" y1="17" x2="21" y2="17" stroke="currentColor" stroke-width="1.7"/></svg>',
    },
  ],
  positions: [
    {
      id: 'long',
      label: 'Long Position',
      key: 'L',
      svg: '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="4" y="4" width="16" height="8" fill="rgba(8,153,129,0.35)" stroke="#089981" stroke-width="1.5"/><rect x="4" y="12" width="16" height="8" fill="rgba(242,54,69,0.35)" stroke="#f23645" stroke-width="1.5"/><line x1="3" y1="12" x2="21" y2="12" stroke="#ffffff" stroke-width="1.6"/></svg>',
    },
    {
      id: 'short',
      label: 'Short Position',
      key: 'S',
      svg: '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="4" y="4" width="16" height="8" fill="rgba(242,54,69,0.35)" stroke="#f23645" stroke-width="1.5"/><rect x="4" y="12" width="16" height="8" fill="rgba(8,153,129,0.35)" stroke="#089981" stroke-width="1.5"/><line x1="3" y1="12" x2="21" y2="12" stroke="#ffffff" stroke-width="1.6"/></svg>',
    },
  ],
};

const groupCurrentTool = {
  lines: 'trendline',
  channels: 'channel',
  positions: 'long',
};

let openFlyoutGroup = null;

function closeToolFlyout() {
  openFlyoutGroup = null;
  toolFlyoutEl.classList.add('hidden');
}

function openToolFlyout(groupKey, anchorBtn) {
  const items = TOOL_GROUPS[groupKey];
  if (!items) return;

  if (openFlyoutGroup === groupKey && !toolFlyoutEl.classList.contains('hidden')) {
    closeToolFlyout();
    return;
  }

  document.querySelectorAll('.currency-popup').forEach((el) => el.classList.add('hidden'));
  openFlyoutGroup = groupKey;

  toolFlyoutEl.innerHTML = items
    .map(
      (item) => `
      <button class="flyout-item ${store.activeTool === item.id ? 'active' : ''}" data-flyout-tool="${item.id}">
        ${item.svg}
        <span class="flyout-item-label">${item.label}</span>
        <span class="flyout-item-key">${item.key}</span>
      </button>
    `
    )
    .join('');

  toolFlyoutEl.querySelectorAll('[data-flyout-tool]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      btn.blur();
      const toolId = btn.dataset.flyoutTool;
      groupCurrentTool[groupKey] = toolId;
      for (const p of panes) p.drawingLayer?.cancelDraft();
      store.setActiveTool(toolId);
      closeToolFlyout();
    });
  });

  const rect = anchorBtn.getBoundingClientRect();
  toolFlyoutEl.style.left = `${Math.round(rect.right + 6)}px`;
  toolFlyoutEl.style.top = `${Math.round(rect.top)}px`;
  toolFlyoutEl.classList.remove('hidden');
}

function openWidthFlyout(anchorBtn) {
  if (openFlyoutGroup === 'width' && !toolFlyoutEl.classList.contains('hidden')) {
    closeToolFlyout();
    return;
  }

  document.querySelectorAll('.currency-popup').forEach((el) => el.classList.add('hidden'));
  openFlyoutGroup = 'width';

  const curW = store.settings.defaultLineWidth || 2;
  const widths = [1, 2, 3, 4];
  toolFlyoutEl.innerHTML = widths
    .map(
      (w) => `
      <button class="flyout-item ${curW === w ? 'active' : ''}" data-flyout-width="${w}">
        <span class="width-preview-line" style="height:${w}px"></span>
        <span class="flyout-item-label">${w}px</span>
      </button>
    `
    )
    .join('');

  toolFlyoutEl.querySelectorAll('[data-flyout-width]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      btn.blur();
      const w = Number(btn.dataset.flyoutWidth);
      store.setSetting('defaultLineWidth', w);
      if (store.selectedDrawingIds.length > 0) {
        store.updateDrawings(store.selectedDrawingIds, { lineWidth: w }, true);
      }
      closeToolFlyout();
    });
  });

  const rect = anchorBtn.getBoundingClientRect();
  toolFlyoutEl.style.left = `${Math.round(rect.right + 6)}px`;
  toolFlyoutEl.style.top = `${Math.round(rect.top)}px`;
  toolFlyoutEl.classList.remove('hidden');
}

// Build Left Drawing Toolbar events
function initDrawingToolbar() {
  toolBarEl.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.blur();
      closeToolFlyout();
      for (const p of panes) p.drawingLayer?.cancelDraft();
      store.setActiveTool(btn.dataset.tool);
    });
  });

  toolBarEl.querySelectorAll('[data-group]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      btn.blur();
      openToolFlyout(btn.dataset.group, btn);
    });
  });

  document.addEventListener('pointerdown', (e) => {
    if (!toolFlyoutEl.classList.contains('hidden') &&
        !toolFlyoutEl.contains(e.target) &&
        !e.target.closest('[data-group]') &&
        !e.target.closest('#btn-default-width')) {
      closeToolFlyout();
    }
  });

  document.getElementById('btn-magnet').addEventListener('click', () => {
    store.setSetting('magnetMode', !store.settings.magnetMode);
  });

  document.getElementById('btn-draw-visible').addEventListener('click', () => {
    store.setSetting('drawingsVisible', !store.settings.drawingsVisible);
  });

  document.getElementById('btn-undo').addEventListener('click', () => {
    store.undo();
  });

  document.getElementById('btn-clear-all').addEventListener('click', () => {
    if (store.drawings.length === 0) return;
    if (confirm(`Delete all ${store.drawings.length} drawings on ${store.getActiveSymbol()}?`)) {
      store.clearAllDrawings();
    }
  });

  const defaultColorInput = document.getElementById('default-color-input');
  defaultColorInput.value = store.getToolColor();
  defaultColorInput.addEventListener('input', (e) => {
    const val = e.target.value;
    if (store.selectedDrawingIds.length > 0) {
      store.updateDrawings(store.selectedDrawingIds, { color: val });
      store.setSetting('defaultColor', val);
    } else {
      store.setToolColor(store.activeTool, val);
    }
  });

  const widthBtn = document.getElementById('btn-default-width');
  widthBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    widthBtn.blur();
    openWidthFlyout(widthBtn);
  });
}

// Floating Selected Drawing Property Bar
function initPropBar() {
  const swatchesHtml = COLOR_PRESETS.map(
    (c) => `<button class="swatch-btn" data-color="${c}" style="background:${c}" title="${c}"></button>`
  ).join('');

  propBarEl.innerHTML = `
    <span class="prop-label" id="prop-type-label">Drawing</span>
    <div class="prop-sep"></div>
    <button class="prop-current-color-btn" id="prop-toolbar-color-btn" title="Apply Current Color (set from left toolbar)">
      <span class="prop-current-color-dot" id="prop-toolbar-color-dot"></span>
      <span>Current</span>
    </button>
    <div class="prop-swatches">${swatchesHtml}</div>
    <div class="prop-sep"></div>
    <div class="prop-widths">
      <button class="prop-w-btn" data-w="1">1px</button>
      <button class="prop-w-btn" data-w="2">2px</button>
      <button class="prop-w-btn" data-w="3">3px</button>
      <button class="prop-w-btn" data-w="4">4px</button>
    </div>
    <div class="prop-sep"></div>
    <button class="prop-del-btn" id="prop-delete-btn" title="Delete (Delete)">🗑 Delete</button>
  `;

  propBarEl.querySelector('#prop-toolbar-color-btn').addEventListener('click', (e) => {
    e.currentTarget.blur();
    if (store.selectedDrawingIds.length === 0) return;
    const toolbarColor = store.settings.defaultColor || (store.settings.theme === 'light' ? '#000000' : '#ffffff');
    store.updateDrawings(store.selectedDrawingIds, { color: toolbarColor }, true);
  });

  propBarEl.querySelectorAll('.swatch-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (store.selectedDrawingIds.length === 0) return;
      store.updateDrawings(store.selectedDrawingIds, { color: btn.dataset.color }, true);
    });
  });

  propBarEl.querySelectorAll('.prop-w-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (store.selectedDrawingIds.length === 0) return;
      store.updateDrawings(store.selectedDrawingIds, { lineWidth: Number(btn.dataset.w) }, true);
    });
  });

  propBarEl.querySelector('#prop-delete-btn').addEventListener('click', () => {
    if (store.selectedDrawingIds.length > 0) {
      store.deleteDrawings(store.selectedDrawingIds);
    }
  });
}

const TYPE_LABELS = {
  trendline: 'Trendline',
  polyline: 'Polyline',
  hline: 'Horizontal Line',
  channel: 'Parallel Channel',
  hchannel: 'Horizontal Channel',
  fib: 'Fib Retracement',
  brush: 'Brush',
  long: 'Long Position',
  short: 'Short Position',
  circle: 'Circle',
};

function renderCurrencyPopup() {
  const activePane = store.getActivePane();
  const cur = store.settings.displayCurrency || 'USDT';
  const nativeUnit = inferCurrencyUnit(activePane.symbol || 'BTCUSDT', activePane.market || 'BINANCE');
  const rateStr = Math.round(store.settings.krwRate || 1400).toLocaleString('en-US');

  currencyPopupEl.innerHTML = `
    <button class="currency-opt ${cur !== 'KRW' ? 'active' : ''}" data-curr="USDT">
      <span>${nativeUnit}</span>
      <span>${cur !== 'KRW' ? '✓' : ''}</span>
    </button>
    <button class="currency-opt ${cur === 'KRW' ? 'active' : ''}" data-curr="KRW">
      <span>KRW (₩)</span>
      <span>${cur === 'KRW' ? '✓' : ''}</span>
    </button>
    <div class="currency-rate-note">1 USD ≈ ₩${rateStr}</div>
  `;

  currencyPopupEl.querySelectorAll('.currency-opt').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      btn.blur();
      store.setSetting('displayCurrency', btn.dataset.curr);
      currencyPopupEl.classList.add('hidden');
    });
  });
}

function initCurrencyControl() {
  btnCurrencyEl.addEventListener('click', (e) => {
    e.stopPropagation();
    btnCurrencyEl.blur();
    const willOpen = currencyPopupEl.classList.contains('hidden');
    closeToolFlyout();
    if (willOpen) {
      renderCurrencyPopup();
      currencyPopupEl.classList.remove('hidden');
    } else {
      currencyPopupEl.classList.add('hidden');
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (!currencyPopupEl.classList.contains('hidden') &&
        !currencyPopupEl.contains(e.target) &&
        !btnCurrencyEl.contains(e.target)) {
      currencyPopupEl.classList.add('hidden');
    }
  });
}

function syncNativeWindowTheme(theme) {
  try {
    window.pywebview?.api?.set_theme?.(theme);
  } catch {}
}

window.addEventListener('pywebviewready', () => {
  syncNativeWindowTheme(store.settings.theme === 'light' ? 'light' : 'dark');
});

function syncUI() {
  const theme = store.settings.theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  setCursorTheme(theme);
  syncNativeWindowTheme(theme);
  if (btnGridEl) {
    btnGridEl.classList.toggle('active', Boolean(store.settings.showGrid));
  }
  if (btnThemeEl) {
    btnThemeEl.innerHTML = theme === 'light' ? ICON_MOON : ICON_SUN;
    btnThemeEl.title = theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode';
  }

  rebuildLayoutIfNeeded();

  const activePane = store.getActivePane();
  const activeSymbol = activePane.symbol || 'BTCUSDT';
  const activeMarket = activePane.market || 'BINANCE';

  // Header currency button label
  const isKrw = store.settings.displayCurrency === 'KRW';
  if (currencyLabelEl) {
    currencyLabelEl.textContent = isKrw ? 'KRW' : inferCurrencyUnit(activeSymbol, activeMarket);
  }
  if (btnCurrencyEl) {
    btnCurrencyEl.classList.toggle('is-krw', isKrw);
  }

  // Header symbol & live ticker
  symbolNameEl.textContent = activeSymbol;
  exchangeBadgeEl.textContent = activeMarket;
  ensureHeaderTicker(activeSymbol);

  // Timeframe active state
  tfBarEl.querySelectorAll('.tf-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tf === activePane.interval);
  });

  // Indicator toggles
  btnVolEl.classList.toggle('active', activePane.showVolume);
  btnRsiEl.classList.toggle('active', activePane.showRsi);

  // Layout active state
  layoutBarEl.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.layout === store.settings.layout);
  });

  // Sync & Scale buttons
  btnSyncEl.classList.toggle('active', store.settings.syncCrosshair);
  btnLogEl.classList.toggle('active', activePane.logScale);

  // Left toolbar active states (standalone buttons + grouped flyout buttons)
  toolBarEl.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === store.activeTool);
  });

  toolBarEl.querySelectorAll('[data-group]').forEach((btn) => {
    const groupKey = btn.dataset.group;
    const items = TOOL_GROUPS[groupKey] || [];
    const activeItem = items.find((i) => i.id === store.activeTool);
    if (activeItem) {
      groupCurrentTool[groupKey] = activeItem.id;
    }
    const displayItem = items.find((i) => i.id === groupCurrentTool[groupKey]) || items[0];
    const slot = btn.querySelector('.tool-icon-slot');
    if (slot && displayItem) {
      slot.innerHTML = displayItem.svg;
    }
    btn.classList.toggle('active', Boolean(activeItem));
  });
  document.getElementById('btn-magnet').classList.toggle('active', store.settings.magnetMode);
  document.getElementById('btn-draw-visible').classList.toggle('active', store.settings.drawingsVisible);

  const activeToolColor = store.getToolColor();
  const defaultColorRing = document.getElementById('default-color-ring');
  if (defaultColorRing) defaultColorRing.style.background = activeToolColor;
  const defaultColorInput = document.getElementById('default-color-input');
  if (defaultColorInput && document.activeElement !== defaultColorInput) {
    defaultColorInput.value = activeToolColor;
  }
  const widthLabel = document.getElementById('default-width-label');
  if (widthLabel) widthLabel.textContent = `${store.settings.defaultLineWidth}px`;

  // Floating selected drawing(s) property bar
  const selectedList = store.getSelectedDrawings();
  if (selectedList.length > 0) {
    const first = selectedList[0];
    propBarEl.classList.remove('hidden');
    propBarEl.querySelector('#prop-type-label').textContent =
      selectedList.length === 1
        ? (TYPE_LABELS[first.type] || 'Drawing')
        : `${selectedList.length} Selected`;
    const toolbarColorDot = propBarEl.querySelector('#prop-toolbar-color-dot');
    if (toolbarColorDot) {
      toolbarColorDot.style.background =
        store.settings.defaultColor || (store.settings.theme === 'light' ? '#000000' : '#ffffff');
    }
    propBarEl.querySelectorAll('.prop-w-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.w) === (first.lineWidth || 2));
    });
  } else {
    propBarEl.classList.add('hidden');
  }
}

// Top-bar indicator & scale events
btnVolEl.addEventListener('click', () => {
  const active = store.getActivePane();
  store.updateActivePane({ showVolume: !active.showVolume });
});

btnRsiEl.addEventListener('click', () => {
  const active = store.getActivePane();
  store.updateActivePane({ showRsi: !active.showRsi });
});

btnSyncEl.addEventListener('click', () => {
  store.setSetting('syncCrosshair', !store.settings.syncCrosshair);
});

btnLogEl.addEventListener('click', () => {
  const active = store.getActivePane();
  store.updateActivePane({ logScale: !active.logScale });
});

btnFitEl.addEventListener('click', () => {
  btnFitEl.blur();
  const pane = panes[store.settings.activePaneIndex];
  pane?.fitContent();
});

btnGridEl.addEventListener('click', () => {
  btnGridEl.blur();
  store.setSetting('showGrid', !store.settings.showGrid);
});

btnThemeEl.addEventListener('click', () => {
  btnThemeEl.blur();
  const next = store.settings.theme === 'light' ? 'dark' : 'light';
  store.setSetting('theme', next);
});

function closeAboutModal() {
  aboutModalEl?.classList.add('hidden');
}

btnAboutEl?.addEventListener('click', () => {
  btnAboutEl.blur();
  closeToolFlyout();
  currencyPopupEl?.classList.add('hidden');
  aboutModalEl?.classList.remove('hidden');
});
aboutModalBackdrop?.addEventListener('click', closeAboutModal);
aboutModalClose?.addEventListener('click', closeAboutModal);

// Clipboard for Ctrl+C / Ctrl+V / Ctrl+D on drawings
let clipboardDrawings = [];
let pasteCount = 0;

function computePasteOffsets(pane, step = 1) {
  let dt = (TIMEFRAME_MAP[pane?.interval]?.seconds || 900) * 4 * step;
  let dp = 0;
  try {
    const dl = pane?.drawingLayer;
    if (dl && pane.candles.length > 0) {
      const bounds = dl.getPlotBounds();
      const midX = bounds.plotWidth * 0.5;
      const midY = bounds.plotHeight * 0.5;
      const t0 = dl.xToTime(midX, true);
      const t1 = dl.xToTime(midX + 24 * step, true);
      if (t0 !== null && t1 !== null && t1 !== t0) dt = t1 - t0;

      const p0 = dl.yToPrice(midY);
      const p1 = dl.yToPrice(midY + 18 * step);
      if (p0 !== null && p1 !== null) dp = p1 - p0;
    }
  } catch {}
  return { dt, dp };
}

function cloneDrawingsWithOffset(items, pane, step = 1) {
  const { dt, dp } = computePasteOffsets(pane, step);
  return items.map((orig) => {
    const d = JSON.parse(JSON.stringify(orig));
    d.id = createId();
    if (d.type === 'hline') {
      d.price += dp;
    } else if (d.type === 'hchannel') {
      d.price1 += dp;
      d.price2 += dp;
    } else if (d.type === 'trendline' || d.type === 'fib' || d.type === 'circle' || d.type === 'channel') {
      d.p1 = { time: d.p1.time + dt, price: d.p1.price + dp };
      d.p2 = { time: d.p2.time + dt, price: d.p2.price + dp };
    } else if (d.type === 'brush' || d.type === 'polyline') {
      d.points = (d.points || []).map((p) => ({ time: p.time + dt, price: p.price + dp }));
    } else if (d.type === 'long' || d.type === 'short') {
      d.entry = { time: d.entry.time + dt, price: d.entry.price + dp };
      d.endTime += dt;
      d.tpPrice += dp;
      d.slPrice += dp;
    }
    return d;
  });
}

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  // Always block Chrome's Ctrl+D bookmark dialog inside the app
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
    e.preventDefault();
  }

  if (aboutModalEl && !aboutModalEl.classList.contains('hidden')) {
    if (e.key === 'Escape') closeAboutModal();
    return;
  }

  if (isSymbolModalOpen()) {
    if (e.key === 'Escape') closeSymbolModal();
    return;
  }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

  if (e.ctrlKey || e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === 'z') {
      e.preventDefault();
      store.undo();
      return;
    }
    if (k === 'c') {
      const selected = store.getSelectedDrawings();
      if (selected.length > 0) {
        e.preventDefault();
        clipboardDrawings = JSON.parse(JSON.stringify(selected));
        pasteCount = 0;
      }
      return;
    }
    if (k === 'v') {
      if (clipboardDrawings.length > 0) {
        e.preventDefault();
        pasteCount++;
        const activePane = panes[store.settings.activePaneIndex];
        const clones = cloneDrawingsWithOffset(clipboardDrawings, activePane, pasteCount);
        if (store.activeTool !== 'cursor') store.setActiveTool('cursor');
        store.addDrawings(clones, store.getActiveSymbol(), true);
      }
      return;
    }
    if (k === 'd') {
      const selected = store.getSelectedDrawings();
      if (selected.length > 0) {
        const activePane = panes[store.settings.activePaneIndex];
        const clones = cloneDrawingsWithOffset(selected, activePane, 1);
        if (store.activeTool !== 'cursor') store.setActiveTool('cursor');
        store.addDrawings(clones, store.getActiveSymbol(), true);
      }
      return;
    }
    return;
  }

  if (e.key === 'Enter') {
    let finishedAny = false;
    for (const p of panes) {
      if (p.drawingLayer?.finishDraft()) finishedAny = true;
    }
    if (finishedAny) {
      e.preventDefault();
      return;
    }
  }

  if (e.key === 'Escape') {
    if (!toolFlyoutEl.classList.contains('hidden')) {
      closeToolFlyout();
      return;
    }
    const openCurr = document.querySelector('.currency-popup:not(.hidden)');
    if (openCurr) {
      openCurr.classList.add('hidden');
      return;
    }

    let handledDraft = false;
    for (const p of panes) {
      const dl = p.drawingLayer;
      if (!dl) continue;
      if (dl.draft && dl.draft.type === 'polyline' && dl.draft.points.length >= 2) {
        if (dl.finishDraft()) handledDraft = true;
      } else if (dl.cancelDraft()) {
        handledDraft = true;
      }
    }
    // If a drawing was in progress, finish/cancel the draft and stay in the same drawing tool
    if (handledDraft) return;

    if (store.activeTool !== 'cursor') {
      store.setActiveTool('cursor');
    } else if (store.selectedDrawingIds.length > 0) {
      store.setSelectedDrawingIds([]);
    }
    return;
  }

  if ((e.key === 'Delete' || e.key === 'Backspace') && store.selectedDrawingIds.length > 0) {
    e.preventDefault();
    store.deleteDrawings(store.selectedDrawingIds);
    return;
  }

  if (e.altKey) return;

  const keyMap = {
    v: 'cursor',
    t: 'trendline',
    p: 'polyline',
    h: 'hline',
    k: 'channel',
    g: 'hchannel',
    f: 'fib',
    b: 'brush',
    l: 'long',
    s: 'short',
    c: 'circle',
  };
  const lower = e.key.toLowerCase();
  if (keyMap[lower]) {
    for (const p of panes) p.drawingLayer?.cancelDraft();
    store.setActiveTool(keyMap[lower]);
  } else if (lower === 'm') {
    store.setSetting('magnetMode', !store.settings.magnetMode);
  }
});

// WebSocket status indicator
klineStream.onStatus((state) => {
  wsDotEl.className = `ws-dot ${state}`;
  wsDotEl.title =
    state === 'connected'
      ? 'Binance Live Connected'
      : state === 'connecting'
      ? 'Connecting...'
      : 'Reconnecting...';
});

// Block default browser right-click menu on app UI (allow on text inputs)
document.addEventListener('contextmenu', (e) => {
  if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') {
    e.preventDefault();
  }
});

// Live USD/KRW exchange rate refresher (for KRW display mode)
async function refreshFxRate() {
  const rate = await fetchUsdKrwRate();
  if (rate) {
    store.setSetting('krwRate', rate);
  }
}

// Boot (prioritize chart data & WebSocket first; defer FX rate fetch)
initCustomCursor();
initSymbolModal();
initCurrencyControl();
initTimeframeBar();
initLayoutBar();
initDrawingToolbar();
initPropBar();
initAutoUpdater();
store.subscribe(syncUI);
syncUI();

function initAutoUpdater() {
  const toastEl = document.getElementById('update-toast');
  const toastTitleEl = document.getElementById('update-toast-title');
  const toastDescEl = document.getElementById('update-toast-desc');
  const toastCloseEl = document.getElementById('update-toast-close');
  const progressWrapEl = document.getElementById('update-progress-wrap');
  const progressBarEl = document.getElementById('update-progress-bar');
  const actionsEl = document.getElementById('update-toast-actions');
  const btnLaterEl = document.getElementById('update-btn-later');
  const btnNowEl = document.getElementById('update-btn-now');
  const aboutVersionEl = document.getElementById('about-version');
  const btnCheckUpdatesEl = document.getElementById('btn-check-updates');
  const aboutStatusEl = document.getElementById('about-update-status');

  let dismissedVersion = null;
  let pollTimer = null;

  function renderUpdateState(state) {
    if (!state) return;
    if (aboutVersionEl && state.current_version) {
      aboutVersionEl.textContent = `v${state.current_version}`;
    }

    if (aboutStatusEl && btnCheckUpdatesEl) {
      if (state.status === 'checking') {
        btnCheckUpdatesEl.disabled = true;
        aboutStatusEl.classList.remove('hidden');
        aboutStatusEl.textContent = 'Checking for updates...';
      } else if (state.status === 'up_to_date') {
        btnCheckUpdatesEl.disabled = false;
        aboutStatusEl.classList.remove('hidden');
        aboutStatusEl.textContent = `You are on the latest version (v${state.current_version}).`;
      } else if (state.status === 'available') {
        btnCheckUpdatesEl.disabled = false;
        aboutStatusEl.classList.remove('hidden');
        aboutStatusEl.textContent = `New version v${state.latest_version} is available!`;
      } else if (state.status === 'downloading') {
        btnCheckUpdatesEl.disabled = true;
        aboutStatusEl.classList.remove('hidden');
        aboutStatusEl.textContent = `Downloading v${state.latest_version}... ${state.progress || 0}%`;
      } else if (state.status === 'installing') {
        btnCheckUpdatesEl.disabled = true;
        aboutStatusEl.classList.remove('hidden');
        aboutStatusEl.textContent = 'Installing update and restarting...';
      } else if (state.status === 'error') {
        btnCheckUpdatesEl.disabled = false;
        aboutStatusEl.classList.remove('hidden');
        aboutStatusEl.textContent = state.error ? `Update check failed: ${state.error}` : 'Update check failed.';
      }
    }

    if (!toastEl) return;
    if (state.status === 'available' && dismissedVersion !== state.latest_version) {
      toastEl.classList.remove('hidden');
      toastTitleEl.textContent = `PulsePlot v${state.latest_version} Available`;
      toastDescEl.textContent = `Current: v${state.current_version}. Update now to install the latest release.`;
      progressWrapEl.classList.add('hidden');
      actionsEl.classList.remove('hidden');
    } else if (state.status === 'downloading') {
      toastEl.classList.remove('hidden');
      toastTitleEl.textContent = `Updating to v${state.latest_version}...`;
      toastDescEl.textContent = `Downloading installer (${state.progress || 0}%)`;
      progressWrapEl.classList.remove('hidden');
      progressBarEl.style.width = `${state.progress || 0}%`;
      actionsEl.classList.add('hidden');
    } else if (state.status === 'installing') {
      toastEl.classList.remove('hidden');
      toastTitleEl.textContent = 'Installing Update...';
      toastDescEl.textContent = 'PulsePlot will restart automatically.';
      progressWrapEl.classList.remove('hidden');
      progressBarEl.style.width = '100%';
      actionsEl.classList.add('hidden');
    } else if (state.status === 'error' && !toastEl.classList.contains('hidden')) {
      toastTitleEl.textContent = 'Update Failed';
      toastDescEl.textContent = state.error || 'Could not complete update.';
      progressWrapEl.classList.add('hidden');
      actionsEl.classList.remove('hidden');
    }
  }

  async function pollStatus() {
    const api = window.pywebview?.api;
    if (!api?.get_update_status) return;
    try {
      const state = await api.get_update_status();
      renderUpdateState(state);
      const fast = state.status === 'checking' || state.status === 'downloading' || state.status === 'installing';
      clearTimeout(pollTimer);
      if (fast || state.status === 'idle') {
        pollTimer = setTimeout(pollStatus, fast ? 250 : 1200);
      }
    } catch {
      // Ignore if running in plain browser without pywebview
    }
  }

  const dismiss = () => {
    toastEl?.classList.add('hidden');
    window.pywebview?.api?.get_update_status?.().then((s) => {
      if (s?.latest_version) dismissedVersion = s.latest_version;
    }).catch(() => {});
  };

  toastCloseEl?.addEventListener('click', dismiss);
  btnLaterEl?.addEventListener('click', dismiss);
  btnNowEl?.addEventListener('click', async () => {
    const api = window.pywebview?.api;
    if (!api?.start_update) return;
    await api.start_update();
    pollStatus();
  });

  btnCheckUpdatesEl?.addEventListener('click', async () => {
    const api = window.pywebview?.api;
    if (!api?.check_updates) return;
    dismissedVersion = null;
    await api.check_updates();
    pollStatus();
  });

  window.addEventListener('pywebviewready', () => setTimeout(pollStatus, 600));
  if (window.pywebview?.api) setTimeout(pollStatus, 600);
}

setTimeout(() => {
  refreshFxRate();
  setInterval(refreshFxRate, 5 * 60 * 1000);
}, 1500);

// Auto-resync latest candles immediately when returning to a backgrounded tab
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    for (const p of panes) {
      p.loadData(p.symbol, p.interval, { isInitial: false, resetVertical: false });
    }
  }
});
