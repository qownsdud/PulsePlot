// Central state & persistence store for Multi-Symbol Chart App

const STORAGE_KEY_SETTINGS = 'btcusdt_chart_settings_v1';
const STORAGE_KEY_DRAWINGS = 'btcusdt_chart_drawings_v1';

export const TIMEFRAMES = [
  { id: '1m', label: '1m', seconds: 60 },
  { id: '3m', label: '3m', seconds: 180 },
  { id: '5m', label: '5m', seconds: 300 },
  { id: '15m', label: '15m', seconds: 900 },
  { id: '30m', label: '30m', seconds: 1800 },
  { id: '1h', label: '1h', seconds: 3600 },
  { id: '4h', label: '4h', seconds: 14400 },
  { id: '1d', label: '1D', seconds: 86400 },
  { id: '1w', label: '1W', seconds: 604800 },
  { id: '1M', label: '1M', seconds: 2592000 },
];

export const TIMEFRAME_MAP = Object.fromEntries(TIMEFRAMES.map((t) => [t.id, t]));

export const COLOR_PRESETS = [
  '#2962ff', // TradingView Blue
  '#26a69a', // Up Green
  '#ef5350', // Down Red
  '#f7931a', // Bitcoin Orange
  '#ffeb3b', // Yellow
  '#ab47bc', // Purple
  '#00bcd4', // Cyan
  '#ffffff', // White
  '#9598a1', // Gray
];

const DEFAULT_SETTINGS = {
  layout: '1', // '1' | '2h' | '2v' | '4'
  activePaneIndex: 0,
  syncCrosshair: true,
  magnetMode: false,
  drawingsVisible: true,
  defaultColor: '#ffffff',
  toolColors: {}, // per-tool last used color, e.g. { trendline: '#ffeb3b', hline: '#ef5350' }
  defaultLineWidth: 2,
  displayCurrency: 'USDT', // 'USDT' | 'KRW'
  krwRate: 1400,
  theme: 'dark', // 'dark' | 'light'
  showGrid: false,
  panes: [
    { id: 0, symbol: 'BTCUSDT', market: 'BINANCE', interval: '15m', showVolume: true, showRsi: true, rsiPeriod: 14, logScale: false, barSpacing: 8, rightOffset: 12, autoScale: true, priceRange: null, rsiHeight: 125, indicatorsCollapsed: false },
    { id: 1, symbol: 'BTCUSDT', market: 'BINANCE', interval: '4h', showVolume: true, showRsi: false, rsiPeriod: 14, logScale: false, barSpacing: 8, rightOffset: 12, autoScale: true, priceRange: null, rsiHeight: 125, indicatorsCollapsed: false },
    { id: 2, symbol: 'BTCUSDT', market: 'BINANCE', interval: '1h', showVolume: true, showRsi: false, rsiPeriod: 14, logScale: false, barSpacing: 8, rightOffset: 12, autoScale: true, priceRange: null, rsiHeight: 125, indicatorsCollapsed: false },
    { id: 3, symbol: 'BTCUSDT', market: 'BINANCE', interval: '1d', showVolume: true, showRsi: false, rsiPeriod: 14, logScale: false, barSpacing: 8, rightOffset: 12, autoScale: true, priceRange: null, rsiHeight: 125, indicatorsCollapsed: false },
  ],
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('localStorage save failed:', err);
  }
}

export function resolveThemeColor(color, theme = 'dark') {
  if (!color) return theme === 'light' ? '#000000' : '#ffffff';
  const lower = String(color).trim().toLowerCase();
  if (theme === 'light' && (lower === '#ffffff' || lower === '#fff')) return '#000000';
  if (theme !== 'light' && (lower === '#000000' || lower === '#000')) return '#ffffff';
  return color;
}

class AppStore {
  constructor() {
    const savedSettings = loadJson(STORAGE_KEY_SETTINGS, {});
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...savedSettings,
      toolColors: { ...(savedSettings.toolColors || {}) },
      panes: DEFAULT_SETTINGS.panes.map((def, idx) => ({
        ...def,
        ...(savedSettings.panes?.[idx] || {}),
      })),
    };

    // Upgrade legacy default blue (#2962ff) to theme-matching default (white for dark, black for light)
    if (!savedSettings.defaultColor || savedSettings.defaultColor.toLowerCase() === '#2962ff') {
      this.settings.defaultColor = this.settings.theme === 'light' ? '#000000' : '#ffffff';
    }

    // Migrate legacy flat array drawings -> per-symbol map
    const savedDrawings = loadJson(STORAGE_KEY_DRAWINGS, {});
    if (Array.isArray(savedDrawings)) {
      this.drawingsBySymbol = { BTCUSDT: savedDrawings };
      saveJson(STORAGE_KEY_DRAWINGS, this.drawingsBySymbol);
    } else if (savedDrawings && typeof savedDrawings === 'object') {
      this.drawingsBySymbol = savedDrawings;
    } else {
      this.drawingsBySymbol = {};
    }

    this.activeTool = 'cursor'; // cursor | trendline | polyline | hline | fib | brush | long | short | circle
    this.selectedDrawingIds = [];
    this.undoStack = [];
    this.listeners = new Set();
    this.drawingListeners = new Set();
    this.scaleUndoListeners = new Set();
  }

  get selectedDrawingId() {
    return this.selectedDrawingIds.length === 1 ? this.selectedDrawingIds[0] : null;
  }

  isSelected(id) {
    return this.selectedDrawingIds.includes(id);
  }

  get drawings() {
    return this.getDrawings(this.getActiveSymbol());
  }

  getActiveSymbol() {
    return this.getActivePane().symbol || 'BTCUSDT';
  }

  getDrawings(symbol) {
    const sym = symbol || 'BTCUSDT';
    if (!this.drawingsBySymbol[sym]) this.drawingsBySymbol[sym] = [];
    return this.drawingsBySymbol[sym];
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  subscribeDrawings(fn) {
    this.drawingListeners.add(fn);
    return () => this.drawingListeners.delete(fn);
  }

  subscribeScaleUndo(fn) {
    this.scaleUndoListeners.add(fn);
    return () => this.scaleUndoListeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this);
  }

  emitDrawings() {
    saveJson(STORAGE_KEY_DRAWINGS, this.drawingsBySymbol);
    for (const fn of this.drawingListeners) fn(this.drawingsBySymbol);
  }

  saveSettings() {
    saveJson(STORAGE_KEY_SETTINGS, this.settings);
  }

  getActivePane() {
    return this.settings.panes[this.settings.activePaneIndex] || this.settings.panes[0];
  }

  setActivePaneIndex(idx) {
    if (this.settings.activePaneIndex === idx) return;
    this.settings.activePaneIndex = idx;
    this.selectedDrawingIds = [];
    this.saveSettings();
    this.emit();
  }

  setLayout(layout) {
    this.settings.layout = layout;
    const maxPanes = layout === '1' ? 1 : layout === '4' ? 4 : 2;
    if (this.settings.activePaneIndex >= maxPanes) {
      this.settings.activePaneIndex = 0;
    }
    this.saveSettings();
    this.emit();
  }

  updatePane(idx, patch) {
    this.settings.panes[idx] = { ...this.settings.panes[idx], ...patch };
    this.saveSettings();
    this.emit();
  }

  savePaneScale(idx, patch) {
    this.settings.panes[idx] = { ...this.settings.panes[idx], ...patch };
    this.saveSettings();
  }

  updateActivePane(patch) {
    this.updatePane(this.settings.activePaneIndex, patch);
  }

  setSetting(key, value) {
    this.settings[key] = value;
    if (key === 'theme') {
      const curDef = (this.settings.defaultColor || '').toLowerCase();
      if (curDef === '#ffffff' || curDef === '#000000' || curDef === '#2962ff' || !curDef) {
        this.settings.defaultColor = value === 'light' ? '#000000' : '#ffffff';
      }
      if (this.settings.toolColors) {
        const nextToolColors = {};
        for (const [k, c] of Object.entries(this.settings.toolColors)) {
          nextToolColors[k] = resolveThemeColor(c, value);
        }
        this.settings.toolColors = nextToolColors;
      }
    }
    this.saveSettings();
    this.emit();
  }

  getToolColor(tool = null) {
    const t = tool || this.activeTool;
    const raw = (t && t !== 'cursor' && this.settings.toolColors?.[t])
      ? this.settings.toolColors[t]
      : (this.settings.defaultColor || (this.settings.theme === 'light' ? '#000000' : '#ffffff'));
    return resolveThemeColor(raw, this.settings.theme);
  }

  setToolColor(tool, color) {
    if (!color) return;
    if (tool && tool !== 'cursor') {
      this.settings.toolColors = { ...(this.settings.toolColors || {}), [tool]: color };
    } else {
      this.settings.defaultColor = color;
    }
    this.saveSettings();
    this.emit();
  }

  setActiveTool(tool) {
    this.activeTool = tool;
    if (tool !== 'cursor') {
      this.selectedDrawingIds = [];
    }
    this.emit();
  }

  setSelectedDrawingIds(ids) {
    const next = Array.from(new Set(ids || []));
    if (
      next.length === this.selectedDrawingIds.length &&
      next.every((id, i) => id === this.selectedDrawingIds[i])
    ) {
      return;
    }
    this.selectedDrawingIds = next;
    this.emit();
    for (const fn of this.drawingListeners) fn(this.drawingsBySymbol);
  }

  setSelectedDrawingId(id) {
    this.setSelectedDrawingIds(id ? [id] : []);
  }

  getSelectedDrawing(symbol = null) {
    if (this.selectedDrawingIds.length !== 1) return null;
    const list = this.getDrawings(symbol || this.getActiveSymbol());
    return list.find((d) => d.id === this.selectedDrawingIds[0]) || null;
  }

  getSelectedDrawings(symbol = null) {
    if (this.selectedDrawingIds.length === 0) return [];
    const set = new Set(this.selectedDrawingIds);
    return this.getDrawings(symbol || this.getActiveSymbol()).filter((d) => set.has(d.id));
  }

  pushUndo(symbol = null) {
    const sym = symbol || this.getActiveSymbol();
    this.undoStack.push({ kind: 'drawings', symbol: sym, snapshot: JSON.stringify(this.getDrawings(sym)) });
    if (this.undoStack.length > 80) this.undoStack.shift();
  }

  pushScaleUndo(paneIndex, scaleSnapshot) {
    if (!scaleSnapshot) return;
    this.undoStack.push({
      kind: 'scale',
      paneIndex,
      snapshot: JSON.parse(JSON.stringify(scaleSnapshot)),
    });
    if (this.undoStack.length > 80) this.undoStack.shift();
  }

  undo() {
    if (this.undoStack.length === 0) return;
    const prev = this.undoStack.pop();

    if (prev.kind === 'scale') {
      const idx = prev.paneIndex;
      if (this.settings.panes[idx]) {
        this.settings.panes[idx] = { ...this.settings.panes[idx], ...prev.snapshot };
        this.saveSettings();
        for (const fn of this.scaleUndoListeners) fn(idx, prev.snapshot);
        this.emit();
      }
      return;
    }

    this.drawingsBySymbol[prev.symbol] = JSON.parse(prev.snapshot);
    const activeIds = new Set(this.getDrawings(this.getActiveSymbol()).map((d) => d.id));
    this.selectedDrawingIds = this.selectedDrawingIds.filter((id) => activeIds.has(id));
    this.emitDrawings();
    this.emit();
  }

  addDrawing(drawing, symbol = null) {
    const sym = symbol || this.getActiveSymbol();
    this.pushUndo(sym);
    this.getDrawings(sym).push(drawing);
    this.selectedDrawingIds = this.activeTool === 'cursor' ? [drawing.id] : [];
    this.emitDrawings();
    this.emit();
  }

  addDrawings(drawings, symbol = null, selectAdded = true) {
    if (!drawings || drawings.length === 0) return;
    const sym = symbol || this.getActiveSymbol();
    this.pushUndo(sym);
    const list = this.getDrawings(sym);
    for (const d of drawings) list.push(d);
    if (selectAdded) {
      this.selectedDrawingIds = drawings.map((d) => d.id);
    }
    this.emitDrawings();
    this.emit();
  }

  updateDrawing(id, patch, recordUndo = false, symbol = null) {
    const sym = symbol || this.getActiveSymbol();
    const list = this.getDrawings(sym);
    const idx = list.findIndex((d) => d.id === id);
    if (idx === -1) return;
    if (recordUndo) this.pushUndo(sym);
    list[idx] = { ...list[idx], ...patch };
    this.emitDrawings();
    this.emit();
  }

  updateDrawings(ids, patch, recordUndo = false, symbol = null) {
    if (!ids || ids.length === 0) return;
    const sym = symbol || this.getActiveSymbol();
    const list = this.getDrawings(sym);
    const set = new Set(ids);
    if (recordUndo) this.pushUndo(sym);
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      if (set.has(list[i].id)) {
        list[i] = { ...list[i], ...patch };
        if (patch.color && list[i].type) {
          this.settings.toolColors = { ...(this.settings.toolColors || {}), [list[i].type]: patch.color };
        }
        changed = true;
      }
    }
    if (changed) {
      if (patch.color) this.saveSettings();
      this.emitDrawings();
      this.emit();
    }
  }

  deleteDrawing(id, symbol = null) {
    this.deleteDrawings([id], symbol);
  }

  deleteDrawings(ids, symbol = null) {
    if (!ids || ids.length === 0) return;
    const sym = symbol || this.getActiveSymbol();
    const list = this.getDrawings(sym);
    const set = new Set(ids);
    if (!list.some((d) => set.has(d.id))) return;
    this.pushUndo(sym);
    this.drawingsBySymbol[sym] = list.filter((d) => !set.has(d.id));
    this.selectedDrawingIds = this.selectedDrawingIds.filter((id) => !set.has(id));
    this.emitDrawings();
    this.emit();
  }

  clearAllDrawings(symbol = null) {
    const sym = symbol || this.getActiveSymbol();
    const list = this.getDrawings(sym);
    if (list.length === 0) return;
    this.pushUndo(sym);
    this.drawingsBySymbol[sym] = [];
    this.selectedDrawingIds = [];
    this.emitDrawings();
    this.emit();
  }
}

export const store = new AppStore();

export function createId() {
  return 'd_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

export function formatDisplayPrice(usdtPrice, usdtPrecision = 2) {
  if (usdtPrice === null || usdtPrice === undefined || Number.isNaN(usdtPrice)) return '-';
  if (store.settings.displayCurrency === 'KRW') {
    const krw = usdtPrice * (store.settings.krwRate || 1400);
    const abs = Math.abs(krw);
    const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : 4;
    return krw.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }
  return Number(usdtPrice).toLocaleString('en-US', {
    minimumFractionDigits: usdtPrecision,
    maximumFractionDigits: usdtPrecision,
  });
}
