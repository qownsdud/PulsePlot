// High-DPI Interactive Canvas Drawing Layer synced to Lightweight Charts v5

import { store, createId, TIMEFRAME_MAP, formatDisplayPrice } from './store.js';
import { setChartCursor } from './customCursor.js';

const FIB_LEVELS = [
  { level: 0, color: '#787b86', fill: 'rgba(120, 123, 134, 0.08)' },
  { level: 0.236, color: '#f44336', fill: 'rgba(244, 67, 54, 0.08)' },
  { level: 0.382, color: '#ff9800', fill: 'rgba(255, 152, 0, 0.08)' },
  { level: 0.5, color: '#4caf50', fill: 'rgba(76, 175, 80, 0.08)' },
  { level: 0.618, color: '#00bcd4', fill: 'rgba(0, 188, 212, 0.09)' },
  { level: 0.786, color: '#2196f3', fill: 'rgba(33, 150, 243, 0.08)' },
  { level: 1, color: '#787b86', fill: 'rgba(120, 123, 134, 0.06)' },
];

function hexToRgba(hex, alpha) {
  if (!hex || !hex.startsWith('#')) return `rgba(41, 98, 255, ${alpha})`;
  let h = hex.slice(1);
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const num = parseInt(h, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function formatPrice(p, digits = 2) {
  if (p === null || p === undefined || Number.isNaN(p)) return '';
  return formatDisplayPrice(p, digits);
}

export class DrawingLayer {
  constructor(pane) {
    this.pane = pane; // ChartPane instance
    this.container = pane.chartHost;

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'drawing-canvas';
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this.draft = null; // Drawing currently being created
    this.dragState = null; // { drawingId, handle, startPt, orig, groupOrigs }
    this.marquee = null; // { startX, startY, curX, curY } box selection in cursor mode
    this.isPanning = false; // Left-click panning chart in cursor mode
    this.ctrlPressed = false; // Holding Ctrl for marquee selection mode
    this.pointerPos = null; // { x, y } for crosshair & AutoCAD pickbox
    this.syncedCrosshair = null; // { x, y } synced from another split pane
    this.rafId = null;

    this._bindEvents();
    this.unsubDrawings = store.subscribeDrawings(() => this.requestRender());
    this.unsubStore = store.subscribe(() => {
      this._updateCanvasPointerEvents();
      this.requestRender();
    });
    this._updateCanvasPointerEvents();
  }

  destroy() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.unsubDrawings();
    this.unsubStore();
    this.container.removeEventListener('pointerdown', this._onPointerDown, true);
    this.container.removeEventListener('mousedown', this._onMouseDown, true);
    this.container.removeEventListener('contextmenu', this._onContextMenu, true);
    this.container.removeEventListener('pointerleave', this._onPointerLeave);
    window.removeEventListener('pointermove', this._onPointerMove, true);
    window.removeEventListener('pointerup', this._onPointerUp, true);
    window.removeEventListener('keydown', this._onKeyChange);
    window.removeEventListener('keyup', this._onKeyChange);
    window.removeEventListener('blur', this._onWindowBlur);
    this.canvas.remove();
  }

  _updateCanvasPointerEvents() {
    // Keep canvas pointer-events: none so wheel zoom/scroll always reaches Lightweight Charts
    this.canvas.style.pointerEvents = 'none';
  }

  _bindEvents() {
    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onMouseDown = this._handleMouseDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onContextMenu = this._handleContextMenu.bind(this);
    this._onPointerLeave = () => {
      if (!this.isPanning) setChartCursor(null);
      if (this.pointerPos) {
        this.pointerPos = null;
        this.requestRender();
      }
    };
    this._onKeyChange = (e) => {
      const nextCtrl = Boolean(e.ctrlKey || e.metaKey);
      if (this.ctrlPressed !== nextCtrl) {
        this.ctrlPressed = nextCtrl;
        if (this.pointerPos) this.requestRender();
      }
    };
    this._onWindowBlur = () => {
      this.ctrlPressed = false;
      if (this.isPanning) {
        this.isPanning = false;
        setChartCursor(null);
      }
      this.requestRender();
    };

    // Capture phase on chart container so we can intercept drawing clicks cleanly
    this.container.addEventListener('pointerdown', this._onPointerDown, true);
    this.container.addEventListener('mousedown', this._onMouseDown, true);
    this.container.addEventListener('contextmenu', this._onContextMenu, true);
    this.container.addEventListener('pointerleave', this._onPointerLeave);
    window.addEventListener('pointermove', this._onPointerMove, true);
    window.addEventListener('pointerup', this._onPointerUp, true);
    window.addEventListener('keydown', this._onKeyChange);
    window.addEventListener('keyup', this._onKeyChange);
    window.addEventListener('blur', this._onWindowBlur);
  }

  _handleMouseDown(e) {
    // Suppress browser middle-click autoscroll icon on chart
    if (e.button === 1) {
      e.preventDefault();
    }
  }

  _handleContextMenu(e) {
    // Always block default browser context menu on the chart
    e.preventDefault();
    e.stopPropagation();

    if (this.marquee) {
      this.marquee = null;
      this.requestRender();
      return;
    }

    if (this.draft) {
      if (this.draft.type === 'polyline' && this.draft.points.length >= 2) {
        this.finishDraft();
      } else {
        this.cancelDraft();
      }
      return;
    }

    if (store.activeTool !== 'cursor') {
      store.setActiveTool('cursor');
    } else if (store.selectedDrawingIds.length > 0) {
      store.setSelectedDrawingIds([]);
    }
  }

  getPlotBounds() {
    const rect = this.container.getBoundingClientRect();
    let plotWidth = rect.width - 70;
    let plotHeight = rect.height - 28;
    try {
      const tsWidth = this.pane.chart.timeScale().width();
      if (tsWidth > 0) plotWidth = tsWidth;
      const panes = this.pane.chart.panes();
      if (panes && panes[0] && typeof panes[0].getHeight === 'function') {
        const h = panes[0].getHeight();
        if (h > 0) plotHeight = h;
      }
    } catch {}
    return { width: rect.width, height: rect.height, plotWidth, plotHeight };
  }

  getIntervalSec() {
    return TIMEFRAME_MAP[this.pane.interval]?.seconds || 900;
  }

  timeToX(time) {
    if (!this.pane.chart || time === null || time === undefined) return null;
    const ts = this.pane.chart.timeScale();
    const direct = ts.timeToCoordinate(time);
    if (direct !== null && direct !== undefined) return direct;

    const candles = this.pane.candles;
    if (!candles || candles.length === 0) return null;

    const intervalSec = this.getIntervalSec();
    const first = candles[0];
    const last = candles[candles.length - 1];

    let logical;
    if (time < first.time) {
      logical = (time - first.time) / intervalSec;
    } else if (time > last.time) {
      logical = (candles.length - 1) + (time - last.time) / intervalSec;
    } else {
      // Binary search for cross-timeframe interpolation
      let lo = 0;
      let hi = candles.length - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (candles[mid].time <= time) lo = mid;
        else hi = mid;
      }
      const span = candles[hi].time - candles[lo].time || intervalSec;
      logical = lo + (time - candles[lo].time) / span;
    }

    // Lightweight Charts' logicalToCoordinate returns 0 for non-integer logical indices!
    // Always pass an integer index and interpolate sub-bar fractional offset with barSpacing.
    const baseIdx = Math.floor(logical);
    const frac = logical - baseIdx;
    const xBase = ts.logicalToCoordinate(baseIdx);
    if (xBase === null || xBase === undefined) return null;
    if (frac === 0) return xBase;
    const barSpacing = ts.options().barSpacing || 8;
    return xBase + frac * barSpacing;
  }

  xToTime(x, exact = false) {
    if (!this.pane.chart) return null;
    const candles = this.pane.candles;
    if (!candles || candles.length === 0) return null;

    const ts = this.pane.chart.timeScale();
    const logical = ts.coordinateToLogical(x);
    if (logical === null || logical === undefined) return null;

    const intervalSec = this.getIntervalSec();
    if (logical <= 0) {
      return Math.round(candles[0].time + logical * intervalSec);
    }
    if (logical >= candles.length - 1) {
      return Math.round(candles[candles.length - 1].time + (logical - (candles.length - 1)) * intervalSec);
    }
    if (exact) {
      const lo = Math.floor(logical);
      const hi = Math.min(candles.length - 1, lo + 1);
      const frac = logical - lo;
      return Math.round(candles[lo].time + frac * (candles[hi].time - candles[lo].time));
    }
    const idx = Math.max(0, Math.min(candles.length - 1, Math.round(logical)));
    return candles[idx].time;
  }

  priceToY(price) {
    if (!this.pane.candleSeries || price === null || price === undefined) return null;
    return this.pane.candleSeries.priceToCoordinate(price);
  }

  yToPrice(y) {
    if (!this.pane.candleSeries) return null;
    return this.pane.candleSeries.coordinateToPrice(y);
  }

  pointFromMouse(clientX, clientY, exactTime = false) {
    const rect = this.container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const { plotWidth, plotHeight } = this.getPlotBounds();
    if (x < 0 || y < 0 || x > plotWidth || y > plotHeight) return null;

    let time = this.xToTime(x, exactTime);
    let price = this.yToPrice(y);
    if (time === null || price === null) return null;

    // Magnet mode: snap to nearest OHLC of the hovered candle
    if (store.settings.magnetMode && !exactTime) {
      const snapped = this._applyMagnet(x, y, time, price);
      time = snapped.time;
      price = snapped.price;
    }

    return { time, price, x, y };
  }

  _applyMagnet(x, y, time, price) {
    const candles = this.pane.candles;
    if (!candles.length) return { time, price };
    const ts = this.pane.chart.timeScale();
    const logical = ts.coordinateToLogical(x);
    if (logical === null) return { time, price };
    const idx = Math.round(logical);
    if (idx < 0 || idx >= candles.length) return { time, price };

    const c = candles[idx];
    const candidates = [c.high, c.low, c.open, c.close];
    let bestPrice = price;
    let bestDist = 28; // px threshold
    for (const p of candidates) {
      const cy = this.priceToY(p);
      if (cy !== null) {
        const d = Math.abs(cy - y);
        if (d < bestDist) {
          bestDist = d;
          bestPrice = p;
        }
      }
    }
    return { time: c.time, price: bestPrice };
  }

  _handlePointerDown(e) {
    // Middle-click (wheel click) on a drawing deletes it immediately
    if (e.button === 1) {
      const rect = this.container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const { plotWidth, plotHeight } = this.getPlotBounds();
      if (x >= 0 && y >= 0 && x <= plotWidth && y <= plotHeight && store.settings.drawingsVisible) {
        const hit = this._hitTest(x, y);
        if (hit) {
          e.preventDefault();
          e.stopPropagation();
          store.deleteDrawing(hit.drawing.id, this.pane.symbol);
        }
      }
      return;
    }

    if (e.button !== 0) return; // Left button only
    const rect = this.container.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { height, plotWidth, plotHeight } = this.getPlotBounds();
    const tsHeight = this.pane.chart?.timeScale()?.height?.() || 26;
    const chartAreaBottom = height - tsHeight;

    // Left-click inside the RSI pane (below indicator divider) -> same Ctrl+Drag select & Pan behavior as candlestick pane
    if (
      store.activeTool === 'cursor' &&
      x >= 0 &&
      x <= plotWidth &&
      y > plotHeight + 5 &&
      y <= chartAreaBottom
    ) {
      store.setActivePaneIndex(this.pane.paneIndex);
      if (e.ctrlKey || e.metaKey) {
        e.stopPropagation();
        e.preventDefault();
        if (store.selectedDrawingIds.length > 0) {
          store.setSelectedDrawingIds([]);
        }
        this.marquee = { startX: x, startY: y, curX: x, curY: y };
        this.requestRender();
        return;
      }
      if (store.selectedDrawingIds.length > 0) {
        store.setSelectedDrawingIds([]);
      }
      this.isPanning = true;
      setChartCursor('grabbing');
      this.requestRender();
      return;
    }

    if (x < 0 || y < 0 || x > plotWidth || y > plotHeight) return;

    store.setActivePaneIndex(this.pane.paneIndex);

    const tool = store.activeTool;

    if (tool === 'cursor') {
      // Ctrl + Drag -> Marquee box selection for drawings
      if (e.ctrlKey || e.metaKey) {
        e.stopPropagation();
        e.preventDefault();
        if (store.selectedDrawingIds.length > 0) {
          store.setSelectedDrawingIds([]);
        }
        this.marquee = { startX: x, startY: y, curX: x, curY: y };
        this.requestRender();
        return;
      }

      // Normal click/drag on a drawing -> select & move drawing(s)
      if (store.settings.drawingsVisible) {
        const hit = this._hitTest(x, y);
        if (hit) {
          e.stopPropagation();
          e.preventDefault();

          const isGroupDrag =
            hit.handle === 'body' &&
            store.isSelected(hit.drawing.id) &&
            store.selectedDrawingIds.length > 1;

          if (!isGroupDrag) {
            store.setSelectedDrawingId(hit.drawing.id);
          }

          const pt = this.pointFromMouse(e.clientX, e.clientY, hit.drawing.type === 'brush');
          if (!pt) return;

          if (isGroupDrag) {
            const selectedList = store.getSelectedDrawings(this.pane.symbol);
            this.dragState = {
              drawingId: hit.drawing.id,
              handle: 'body',
              startPt: pt,
              orig: JSON.parse(JSON.stringify(hit.drawing)),
              groupOrigs: JSON.parse(JSON.stringify(selectedList)),
              moved: false,
            };
          } else {
            this.dragState = {
              drawingId: hit.drawing.id,
              handle: hit.handle,
              startPt: pt,
              orig: JSON.parse(JSON.stringify(hit.drawing)),
              groupOrigs: null,
              moved: false,
            };
          }
          this.requestRender();
          return;
        }
      }

      // Normal drag on empty space -> deselect & pan chart with gripping hand cursor (no crosshair)
      if (store.selectedDrawingIds.length > 0) {
        store.setSelectedDrawingIds([]);
      }
      this.isPanning = true;
      setChartCursor('grabbing');
      this.requestRender();
      return;
    }

    // Active drawing tool
    e.stopPropagation();
    e.preventDefault();

    const color = store.getToolColor(tool);
    const lineWidth = store.settings.defaultLineWidth;
    const pt = this.pointFromMouse(e.clientX, e.clientY, tool === 'brush');
    if (!pt) return;

    if (tool === 'hline') {
      store.addDrawing({
        id: createId(),
        type: 'hline',
        price: pt.price,
        color,
        lineWidth,
      });
      return;
    }

    if (tool === 'hchannel') {
      if (!this.draft || this.draft.type !== 'hchannel') {
        this.draft = {
          id: createId(),
          type: 'hchannel',
          price1: pt.price,
          price2: pt.price,
          color,
          lineWidth,
        };
        this.requestRender();
      } else {
        this.draft.price2 = pt.price;
        const finished = { ...this.draft };
        this.draft = null;
        store.addDrawing(finished);
      }
      return;
    }

    if (tool === 'channel') {
      if (!this.draft || this.draft.type !== 'channel') {
        this.draft = {
          id: createId(),
          type: 'channel',
          step: 1,
          p1: { time: pt.time, price: pt.price },
          p2: { time: pt.time, price: pt.price },
          offsetTime: 0,
          offsetPrice: 0,
          color,
          lineWidth,
        };
        this.requestRender();
      } else if (this.draft.step === 1) {
        this.draft.p2 = { time: pt.time, price: pt.price };
        this.draft.step = 2;
        this.requestRender();
      } else {
        const { offsetTime, offsetPrice } = this._calcPerpChannelOffset(this.draft.p1, this.draft.p2, pt.x, pt.y);
        const finished = {
          id: this.draft.id,
          type: 'channel',
          p1: this.draft.p1,
          p2: this.draft.p2,
          offsetTime,
          offsetPrice,
          color: this.draft.color,
          lineWidth: this.draft.lineWidth,
        };
        this.draft = null;
        store.addDrawing(finished);
      }
      return;
    }

    if (tool === 'long' || tool === 'short') {
      const entryY = this.priceToY(pt.price) ?? pt.y;
      const entryX = this.timeToX(pt.time) ?? pt.x;

      // Always spawn at the exact same comfortable pixel size on screen regardless of price/time scale
      const tpPx = 140;
      const slPx = 85;
      const boxWidthPx = 240;

      const pSample = this.yToPrice(entryY + 10);
      const pricePerPx = pSample !== null ? Math.abs(pt.price - pSample) / 10 : pt.price * 0.0002;

      const targetTpY = tool === 'long' ? entryY - tpPx : entryY + tpPx;
      const targetSlY = tool === 'long' ? entryY + slPx : entryY - slPx;

      let tpPrice = this.yToPrice(targetTpY);
      let slPrice = this.yToPrice(targetSlY);

      if (tpPrice === null || tpPrice <= 0 || (tool === 'long' ? tpPrice <= pt.price : tpPrice >= pt.price)) {
        tpPrice = tool === 'long'
          ? pt.price + pricePerPx * tpPx
          : Math.max(0.01, pt.price - pricePerPx * tpPx);
      }
      if (slPrice === null || slPrice <= 0 || (tool === 'long' ? slPrice >= pt.price : slPrice <= pt.price)) {
        slPrice = tool === 'long'
          ? Math.max(0.01, pt.price - pricePerPx * slPx)
          : pt.price + pricePerPx * slPx;
      }

      let endTime = this.xToTime(entryX + boxWidthPx, true);
      if (endTime === null || endTime <= pt.time) {
        endTime = pt.time + 28 * this.getIntervalSec();
      }

      const newId = createId();
      store.addDrawing({
        id: newId,
        type: tool,
        entry: { time: pt.time, price: pt.price },
        endTime,
        tpPrice,
        slPrice,
        color,
        lineWidth,
      });
      // Immediately exit drawing mode back to cursor and select the box for instant TP/SL adjustment
      store.setActiveTool('cursor');
      store.setSelectedDrawingId(newId);
      return;
    }

    if (tool === 'brush') {
      this.draft = {
        id: createId(),
        type: 'brush',
        points: [{ time: pt.time, price: pt.price }],
        color,
        lineWidth,
        _lastX: pt.x,
        _lastY: pt.y,
      };
      this.requestRender();
      return;
    }

    if (tool === 'polyline') {
      if (!this.draft || this.draft.type !== 'polyline') {
        this.draft = {
          id: createId(),
          type: 'polyline',
          points: [{ time: pt.time, price: pt.price }],
          previewPt: { time: pt.time, price: pt.price },
          color,
          lineWidth,
        };
        this.requestRender();
      } else {
        if (e.detail >= 2) {
          this.finishDraft();
          return;
        }
        const prev = this.draft.points[this.draft.points.length - 1];
        if (!prev || prev.time !== pt.time || Math.abs(prev.price - pt.price) > 1e-12) {
          this.draft.points.push({ time: pt.time, price: pt.price });
        }
        this.draft.previewPt = { time: pt.time, price: pt.price };
        this.requestRender();
      }
      return;
    }

    // Two-click tools: trendline, fib, circle
    if (!this.draft) {
      this.draft = {
        id: createId(),
        type: tool,
        p1: { time: pt.time, price: pt.price },
        p2: { time: pt.time, price: pt.price },
        color,
        lineWidth,
      };
      this.requestRender();
    } else {
      this.draft.p2 = { time: pt.time, price: pt.price };
      const finished = { ...this.draft };
      this.draft = null;
      store.addDrawing(finished);
      if (finished.type === 'fib') {
        store.setActiveTool('cursor');
      }
    }
  }

  setSyncedCrosshair(pos) {
    this.syncedCrosshair = pos;
    this.requestRender();
  }

  _calcPerpChannelOffset(p1, p2, mx, my) {
    const x1 = this.timeToX(p1.time);
    const y1 = this.priceToY(p1.price);
    const x2 = this.timeToX(p2.time);
    const y2 = this.priceToY(p2.price);
    if (x1 === null || y1 === null || x2 === null || y2 === null) {
      return { offsetTime: 0, offsetPrice: 0 };
    }

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) {
      const pAt = this.yToPrice(my);
      return { offsetTime: 0, offsetPrice: pAt !== null ? pAt - p1.price : 0 };
    }

    // Unit vector perpendicular to center line (p1 -> p2) in screen space
    const nx = -dy / len;
    const ny = dx / len;

    // Signed perpendicular distance from center line to cursor
    const perpDist = (mx - x1) * nx + (my - y1) * ny;
    const ox = nx * perpDist;
    const oy = ny * perpDist;

    // Convert perpendicular screen vector at midpoint into (offsetTime, offsetPrice)
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const midTime = (p1.time + p2.time) / 2;
    const midPrice = (p1.price + p2.price) / 2;

    const tOffPt = this.xToTime(midX + ox, true);
    const pOffPt = this.yToPrice(midY + oy);

    return {
      offsetTime: tOffPt !== null ? tOffPt - midTime : 0,
      offsetPrice: pOffPt !== null ? pOffPt - midPrice : 0,
    };
  }

  _getChannelScreenCoords(d) {
    const x1 = this.timeToX(d.p1.time);
    const y1 = this.priceToY(d.p1.price);
    const x2 = this.timeToX(d.p2.time);
    const y2 = this.priceToY(d.p2.price);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;

    const offT = d.offsetTime || 0;
    const offP = d.offsetPrice !== undefined ? d.offsetPrice : (d.offset || 0);

    const x1a = this.timeToX(d.p1.time + offT);
    const x2a = this.timeToX(d.p2.time + offT);
    const x1b = this.timeToX(d.p1.time - offT);
    const x2b = this.timeToX(d.p2.time - offT);
    if (x1a === null || x2a === null || x1b === null || x2b === null) return null;

    let y1a, y2a, y1b, y2b;
    if (this.pane.config.logScale) {
      const midP = (d.p1.price + d.p2.price) / 2 || 1;
      const ratio = Math.max(0.01, (midP + offP) / midP);
      y1a = this.priceToY(d.p1.price * ratio);
      y2a = this.priceToY(d.p2.price * ratio);
      y1b = this.priceToY(d.p1.price / ratio);
      y2b = this.priceToY(d.p2.price / ratio);
    } else {
      y1a = this.priceToY(d.p1.price + offP);
      y2a = this.priceToY(d.p2.price + offP);
      const p1Low = d.p1.price - offP;
      const p2Low = d.p2.price - offP;
      y1b = p1Low > 0 ? this.priceToY(p1Low) : (y1a !== null ? y1 + (y1 - y1a) : null);
      y2b = p2Low > 0 ? this.priceToY(p2Low) : (y2a !== null ? y2 + (y2 - y2a) : null);
    }

    if (y1a === null || y2a === null || y1b === null || y2b === null) return null;
    return { x1, y1, x2, y2, x1a, y1a, x2a, y2a, x1b, y1b, x2b, y2b };
  }

  _isVerticalResizeZone(x, y, bounds) {
    const { width, height, plotWidth, plotHeight } = bounds;
    const onRightPriceScale = x >= plotWidth && x <= width + 2 && y >= -2 && y <= height - 28;
    const onIndicatorDivider = Boolean(this.pane.rsiSeries) && Math.abs(y - plotHeight) <= 5 && x >= -2 && x <= width + 2;
    return onRightPriceScale || onIndicatorDivider;
  }

  _isHorizontalResizeZone(x, y, bounds) {
    const { height, plotWidth } = bounds;
    return y > height - 28 && y <= height + 2 && x >= -2 && x <= plotWidth;
  }

  _isCornerUiZone(x, y, bounds) {
    const { width, height, plotWidth } = bounds;
    return x > plotWidth && x <= width + 2 && y > height - 28 && y <= height + 2;
  }

  _handlePointerMove(e) {
    // If hovering over any floating UI popup/toolbar (and not actively dragging/drawing), show arrow cursor & hide chart crosshair
    if (!this.dragState && !this.draft && !this.marquee && !this.isPanning) {
      const target = e.target;
      if (
        target &&
        typeof target.closest === 'function' &&
        (target.closest('.tool-flyout') ||
          target.closest('.currency-popup') ||
          target.closest('.drawing-prop-bar') ||
          target.closest('.symbol-modal') ||
          target.closest('.top-bar') ||
          target.closest('.left-toolbar') ||
          target.closest('.legend-ind') ||
          target.closest('.legend-collapse-btn'))
      ) {
        if (this.pointerPos) {
          this.pointerPos = null;
          this.requestRender();
        }
        setChartCursor('arrow');
        return;
      }
    }

    // Track pointer position inside chart container for crosshair & AutoCAD pickbox
    const cRect = this.container.getBoundingClientRect();
    const cx = e.clientX - cRect.left;
    const cy = e.clientY - cRect.top;
    if (cx >= -1 && cy >= -1 && cx <= cRect.width + 1 && cy <= cRect.height + 1) {
      this.pointerPos = { x: cx, y: cy };
      this.syncedCrosshair = null;
      if (this.isPanning) {
        setChartCursor('grabbing');
      } else {
        const bounds = this.getPlotBounds();
        const canShowAxisCursor = !this.dragState && !this.draft && !this.marquee;
        if (canShowAxisCursor && this._isVerticalResizeZone(cx, cy, bounds)) {
          setChartCursor('ns-resize');
        } else if (canShowAxisCursor && this._isHorizontalResizeZone(cx, cy, bounds)) {
          setChartCursor('ew-resize');
        } else if (canShowAxisCursor && this._isCornerUiZone(cx, cy, bounds)) {
          setChartCursor('arrow');
        } else {
          setChartCursor('none');
        }
      }
      this.requestRender();
    } else if (this.pointerPos) {
      this.pointerPos = null;
      if (!this.isPanning) setChartCursor(null);
      this.requestRender();
    }

    // Handle marquee box selection drag in Cursor mode (spans candlestick + RSI panes)
    if (this.marquee) {
      const { height, plotWidth } = this.getPlotBounds();
      const tsHeight = this.pane.chart?.timeScale()?.height?.() || 26;
      const chartAreaBottom = height - tsHeight;
      this.marquee.curX = Math.max(0, Math.min(plotWidth, cx));
      this.marquee.curY = Math.max(0, Math.min(chartAreaBottom, cy));
      this.requestRender();
      return;
    }

    // Handle dragging existing drawing(s)
    if (this.dragState) {
      const rect = this.container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const { orig, groupOrigs, startPt, handle } = this.dragState;
      const exact = orig.type === 'brush';
      const time = this.xToTime(x, exact);
      const price = this.yToPrice(y);
      if (time === null || price === null) return;

      const curPt = store.settings.magnetMode && !exact && handle !== 'body'
        ? this._applyMagnet(x, y, time, price)
        : { time, price };

      if (!this.dragState.moved) {
        store.pushUndo(this.pane.symbol);
        this.dragState.moved = true;
      }

      const dt = curPt.time - startPt.time;
      const dp = curPt.price - startPt.price;

      // Group drag: move all selected drawings together
      if (groupOrigs && groupOrigs.length > 1) {
        for (const item of groupOrigs) {
          if (item.type === 'hline') {
            store.updateDrawing(item.id, { price: item.price + dp }, false, this.pane.symbol);
          } else if (item.type === 'hchannel') {
            store.updateDrawing(
              item.id,
              { price1: item.price1 + dp, price2: item.price2 + dp },
              false,
              this.pane.symbol
            );
          } else if (item.type === 'trendline' || item.type === 'fib' || item.type === 'circle' || item.type === 'channel') {
            store.updateDrawing(
              item.id,
              {
                p1: { time: item.p1.time + dt, price: item.p1.price + dp },
                p2: { time: item.p2.time + dt, price: item.p2.price + dp },
              },
              false,
              this.pane.symbol
            );
          } else if (item.type === 'brush' || item.type === 'polyline') {
            const movedPoints = item.points.map((p) => ({ time: p.time + dt, price: p.price + dp }));
            store.updateDrawing(item.id, { points: movedPoints }, false, this.pane.symbol);
          } else if (item.type === 'long' || item.type === 'short') {
            store.updateDrawing(
              item.id,
              {
                entry: { time: item.entry.time + dt, price: item.entry.price + dp },
                endTime: item.endTime + dt,
                tpPrice: item.tpPrice + dp,
                slPrice: item.slPrice + dp,
              },
              false,
              this.pane.symbol
            );
          }
        }
        return;
      }

      if (orig.type === 'hline') {
        store.updateDrawing(orig.id, { price: curPt.price });
      } else if (orig.type === 'hchannel') {
        if (handle === 'p1') {
          store.updateDrawing(orig.id, { price1: curPt.price });
        } else if (handle === 'p2') {
          store.updateDrawing(orig.id, { price2: curPt.price });
        } else {
          store.updateDrawing(orig.id, { price1: orig.price1 + dp, price2: orig.price2 + dp });
        }
      } else if (orig.type === 'channel') {
        if (handle === 'p1') {
          store.updateDrawing(orig.id, { p1: { time: curPt.time, price: curPt.price } });
        } else if (handle === 'p2') {
          store.updateDrawing(orig.id, { p2: { time: curPt.time, price: curPt.price } });
        } else if (handle === 'width' || handle === 'width2') {
          const { offsetTime, offsetPrice } = this._calcPerpChannelOffset(orig.p1, orig.p2, x, y);
          store.updateDrawing(orig.id, { offsetTime, offsetPrice });
        } else {
          store.updateDrawing(orig.id, {
            p1: { time: orig.p1.time + dt, price: orig.p1.price + dp },
            p2: { time: orig.p2.time + dt, price: orig.p2.price + dp },
          });
        }
      } else if (orig.type === 'trendline' || orig.type === 'fib' || orig.type === 'circle') {
        if (handle === 'p1') {
          store.updateDrawing(orig.id, { p1: { time: curPt.time, price: curPt.price } });
        } else if (handle === 'p2') {
          store.updateDrawing(orig.id, { p2: { time: curPt.time, price: curPt.price } });
        } else {
          store.updateDrawing(orig.id, {
            p1: { time: orig.p1.time + dt, price: orig.p1.price + dp },
            p2: { time: orig.p2.time + dt, price: orig.p2.price + dp },
          });
        }
      } else if (orig.type === 'brush') {
        const movedPoints = orig.points.map((p) => ({ time: p.time + dt, price: p.price + dp }));
        store.updateDrawing(orig.id, { points: movedPoints });
      } else if (orig.type === 'polyline') {
        if (handle.startsWith('pt_')) {
          const idx = Number(handle.slice(3));
          const nextPoints = orig.points.map((p, i) =>
            i === idx ? { time: curPt.time, price: curPt.price } : p
          );
          store.updateDrawing(orig.id, { points: nextPoints });
        } else {
          const movedPoints = orig.points.map((p) => ({ time: p.time + dt, price: p.price + dp }));
          store.updateDrawing(orig.id, { points: movedPoints });
        }
      } else if (orig.type === 'long' || orig.type === 'short') {
        if (handle === 'tp') {
          const validTp = orig.type === 'long'
            ? Math.max(orig.entry.price + 0.01, curPt.price)
            : Math.min(orig.entry.price - 0.01, curPt.price);
          store.updateDrawing(orig.id, { tpPrice: validTp });
        } else if (handle === 'sl') {
          const validSl = orig.type === 'long'
            ? Math.min(orig.entry.price - 0.01, curPt.price)
            : Math.max(orig.entry.price + 0.01, curPt.price);
          store.updateDrawing(orig.id, { slPrice: validSl });
        } else if (handle === 'right') {
          const minEnd = orig.entry.time + this.getIntervalSec() * 3;
          store.updateDrawing(orig.id, { endTime: Math.max(minEnd, curPt.time) });
        } else if (handle === 'entry') {
          // Move entry line vertically/horizontally while keeping TP/SL levels
          store.updateDrawing(orig.id, {
            entry: { time: orig.entry.time + dt, price: curPt.price },
            endTime: orig.endTime + dt,
          });
        } else {
          // Move entire box preserving TP/SL offsets
          store.updateDrawing(orig.id, {
            entry: { time: orig.entry.time + dt, price: orig.entry.price + dp },
            endTime: orig.endTime + dt,
            tpPrice: orig.tpPrice + dp,
            slPrice: orig.slPrice + dp,
          });
        }
      }
      return;
    }

    // Handle active draft preview
    if (this.draft) {
      const pt = this.pointFromMouse(e.clientX, e.clientY, this.draft.type === 'brush');
      if (!pt) return;

      if (this.draft.type === 'brush') {
        const dist = Math.hypot(pt.x - this.draft._lastX, pt.y - this.draft._lastY);
        if (dist >= 3) {
          this.draft.points.push({ time: pt.time, price: pt.price });
          this.draft._lastX = pt.x;
          this.draft._lastY = pt.y;
          this.requestRender();
        }
      } else if (this.draft.type === 'polyline') {
        this.draft.previewPt = { time: pt.time, price: pt.price };
        this.requestRender();
      } else if (this.draft.type === 'hchannel') {
        this.draft.price2 = pt.price;
        this.requestRender();
      } else if (this.draft.type === 'channel') {
        if (this.draft.step === 1) {
          this.draft.p2 = { time: pt.time, price: pt.price };
        } else {
          const { offsetTime, offsetPrice } = this._calcPerpChannelOffset(this.draft.p1, this.draft.p2, pt.x, pt.y);
          this.draft.offsetTime = offsetTime;
          this.draft.offsetPrice = offsetPrice;
        }
        this.requestRender();
      } else {
        this.draft.p2 = { time: pt.time, price: pt.price };
        this.requestRender();
      }
      return;
    }
  }

  _handlePointerUp() {
    if (this.isPanning) {
      this.isPanning = false;
      setChartCursor(this.pointerPos ? 'none' : null);
      this.requestRender();
    }

    if (this.marquee) {
      const minX = Math.min(this.marquee.startX, this.marquee.curX);
      const maxX = Math.max(this.marquee.startX, this.marquee.curX);
      const minY = Math.min(this.marquee.startY, this.marquee.curY);
      const maxY = Math.max(this.marquee.startY, this.marquee.curY);
      this.marquee = null;

      if ((maxX - minX >= 4 || maxY - minY >= 4) && store.settings.drawingsVisible) {
        const matched = [];
        for (const d of store.getDrawings(this.pane.symbol)) {
          if (this._isDrawingInRect(d, minX, minY, maxX, maxY)) {
            matched.push(d.id);
          }
        }
        store.setSelectedDrawingIds(matched);
      }
      this.requestRender();
      return;
    }

    if (this.dragState) {
      this.dragState = null;
      this.requestRender();
    }
    if (this.draft && this.draft.type === 'brush') {
      const finished = {
        id: this.draft.id,
        type: 'brush',
        points: this.draft.points,
        color: this.draft.color,
        lineWidth: this.draft.lineWidth,
      };
      this.draft = null;
      if (finished.points.length >= 2) {
        store.addDrawing(finished);
      }
      this.requestRender();
    }
  }

  _isDrawingInRect(d, minX, minY, maxX, maxY) {
    const ptIn = (x, y) => x !== null && y !== null && x >= minX && x <= maxX && y >= minY && y <= maxY;
    const rectOverlap = (ax1, ay1, ax2, ay2) =>
      Math.max(ax1, ax2) >= minX && Math.min(ax1, ax2) <= maxX &&
      Math.max(ay1, ay2) >= minY && Math.min(ay1, ay2) <= maxY;

    if (d.type === 'hline') {
      const y = this.priceToY(d.price);
      return y !== null && y >= minY && y <= maxY;
    }

    if (d.type === 'hchannel') {
      const y1 = this.priceToY(d.price1);
      const y2 = this.priceToY(d.price2);
      if (y1 === null || y2 === null) return false;
      return Math.max(y1, y2) >= minY && Math.min(y1, y2) <= maxY;
    }

    if (d.type === 'channel') {
      const ch = this._getChannelScreenCoords(d);
      if (!ch) return false;
      const leftX = Math.min(ch.x1a, ch.x2a, ch.x1b, ch.x2b);
      const rightX = Math.max(ch.x1a, ch.x2a, ch.x1b, ch.x2b);
      const topY = Math.min(ch.y1a, ch.y2a, ch.y1b, ch.y2b);
      const botY = Math.max(ch.y1a, ch.y2a, ch.y1b, ch.y2b);
      return rectOverlap(leftX, topY, rightX, botY);
    }

    if (d.type === 'trendline') {
      const x1 = this.timeToX(d.p1.time);
      const y1 = this.priceToY(d.p1.price);
      const x2 = this.timeToX(d.p2.time);
      const y2 = this.priceToY(d.p2.price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return false;
      if (ptIn(x1, y1) || ptIn(x2, y2)) return true;
      // Check midpoint & bounding overlap for long diagonal lines crossing the box
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      return ptIn(mx, my) || (rectOverlap(x1, y1, x2, y2) && distToSegment((minX + maxX) / 2, (minY + maxY) / 2, x1, y1, x2, y2) <= Math.hypot(maxX - minX, maxY - minY) / 2);
    }

    if (d.type === 'fib') {
      const x1 = this.timeToX(d.p1.time);
      const y1 = this.priceToY(d.p1.price);
      const x2 = this.timeToX(d.p2.time);
      const y2 = this.priceToY(d.p2.price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return false;
      return rectOverlap(x1, y1, x2, y2);
    }

    if (d.type === 'circle') {
      const x1 = this.timeToX(d.p1.time);
      const y1 = this.priceToY(d.p1.price);
      const x2 = this.timeToX(d.p2.time);
      const y2 = this.priceToY(d.p2.price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return false;
      const r = Math.hypot(x2 - x1, y2 - y1);
      const closestX = Math.max(minX, Math.min(x1, maxX));
      const closestY = Math.max(minY, Math.min(y1, maxY));
      return Math.hypot(x1 - closestX, y1 - closestY) <= r;
    }

    if (d.type === 'brush' || d.type === 'polyline') {
      for (const p of d.points || []) {
        const sx = this.timeToX(p.time);
        const sy = this.priceToY(p.price);
        if (ptIn(sx, sy)) return true;
      }
      return false;
    }

    if (d.type === 'long' || d.type === 'short') {
      const x1 = this.timeToX(d.entry.time);
      const x2 = this.timeToX(d.endTime);
      const yTp = this.priceToY(d.tpPrice);
      const ySl = this.priceToY(d.slPrice);
      if (x1 === null || x2 === null || yTp === null || ySl === null) return false;
      return rectOverlap(x1, yTp, x2, ySl);
    }

    return false;
  }

  finishDraft() {
    if (this.draft && this.draft.type === 'polyline') {
      const finished = {
        id: this.draft.id,
        type: 'polyline',
        points: this.draft.points.slice(),
        color: this.draft.color,
        lineWidth: this.draft.lineWidth,
      };
      this.draft = null;
      if (finished.points.length >= 2) {
        store.addDrawing(finished);
      }
      this.requestRender();
      return true;
    }
    return false;
  }

  cancelDraft() {
    if (this.draft) {
      this.draft = null;
      this.requestRender();
      return true;
    }
    return false;
  }

  _getHandles(d) {
    const handles = [];
    if (d.type === 'trendline' || d.type === 'fib' || d.type === 'circle') {
      const x1 = this.timeToX(d.p1.time);
      const y1 = this.priceToY(d.p1.price);
      const x2 = this.timeToX(d.p2.time);
      const y2 = this.priceToY(d.p2.price);
      if (x1 !== null && y1 !== null) handles.push({ name: 'p1', x: x1, y: y1 });
      if (x2 !== null && y2 !== null) handles.push({ name: 'p2', x: x2, y: y2 });
    } else if (d.type === 'hchannel') {
      const { plotWidth } = this.getPlotBounds();
      const y1 = this.priceToY(d.price1);
      const y2 = this.priceToY(d.price2);
      if (y1 !== null) handles.push({ name: 'p1', x: plotWidth * 0.5, y: y1 });
      if (y2 !== null) handles.push({ name: 'p2', x: plotWidth * 0.5, y: y2 });
    } else if (d.type === 'channel') {
      const ch = this._getChannelScreenCoords(d);
      if (ch) {
        handles.push({ name: 'p1', x: ch.x1, y: ch.y1 });
        handles.push({ name: 'p2', x: ch.x2, y: ch.y2 });
        handles.push({ name: 'width', x: (ch.x1a + ch.x2a) / 2, y: (ch.y1a + ch.y2a) / 2 });
        handles.push({ name: 'width2', x: (ch.x1b + ch.x2b) / 2, y: (ch.y1b + ch.y2b) / 2 });
      }
    } else if (d.type === 'polyline') {
      for (let i = 0; i < d.points.length; i++) {
        const x = this.timeToX(d.points[i].time);
        const y = this.priceToY(d.points[i].price);
        if (x !== null && y !== null) handles.push({ name: `pt_${i}`, x, y });
      }
    } else if (d.type === 'long' || d.type === 'short') {
      const x1 = this.timeToX(d.entry.time);
      const x2 = this.timeToX(d.endTime);
      const yEntry = this.priceToY(d.entry.price);
      const yTp = this.priceToY(d.tpPrice);
      const ySl = this.priceToY(d.slPrice);
      if (x1 !== null && x2 !== null && yEntry !== null && yTp !== null && ySl !== null) {
        const xm = (x1 + x2) / 2;
        handles.push({ name: 'tp', x: xm, y: yTp });
        handles.push({ name: 'sl', x: xm, y: ySl });
        handles.push({ name: 'entry', x: x1, y: yEntry });
        handles.push({ name: 'right', x: x2, y: yEntry });
      }
    }
    return handles;
  }

  _hitTest(px, py) {
    const drawings = store.getDrawings(this.pane.symbol);
    const selectedId = store.selectedDrawingId;

    // 1. Check handles of selected drawing first
    if (selectedId) {
      const sel = drawings.find((d) => d.id === selectedId);
      if (sel) {
        for (const h of this._getHandles(sel)) {
          if (Math.hypot(px - h.x, py - h.y) <= 9) {
            return { drawing: sel, handle: h.name };
          }
        }
      }
    }

    // 2. Check drawings in reverse order (topmost first)
    const { plotWidth } = this.getPlotBounds();
    for (let i = drawings.length - 1; i >= 0; i--) {
      const d = drawings[i];
      if (d.type === 'hline') {
        const y = this.priceToY(d.price);
        if (y !== null && Math.abs(py - y) <= 7) {
          return { drawing: d, handle: 'body' };
        }
      } else if (d.type === 'hchannel') {
        const y1 = this.priceToY(d.price1);
        const y2 = this.priceToY(d.price2);
        if (y1 !== null && y2 !== null) {
          if (Math.abs(py - y1) <= 7) return { drawing: d, handle: 'p1' };
          if (Math.abs(py - y2) <= 7) return { drawing: d, handle: 'p2' };
          const minY = Math.min(y1, y2);
          const maxY = Math.max(y1, y2);
          if (py >= minY && py <= maxY) return { drawing: d, handle: 'body' };
        }
      } else if (d.type === 'channel') {
        const ch = this._getChannelScreenCoords(d);
        if (ch) {
          const { x1a, y1a, x2a, y2a, x1b, y1b, x2b, y2b } = ch;
          if (distToSegment(px, py, x1a, y1a, x2a, y2a) <= 7) return { drawing: d, handle: 'body' };
          if (distToSegment(px, py, x1b, y1b, x2b, y2b) <= 7) return { drawing: d, handle: 'body' };
          // Exact 2D parallelogram interior check
          const v1x = x2a - x1a;
          const v1y = y2a - y1a;
          const v2x = x1b - x1a;
          const v2y = y1b - y1a;
          const det = v1x * v2y - v1y * v2x;
          if (Math.abs(det) > 1e-3) {
            const rx = px - x1a;
            const ry = py - y1a;
            const s = (rx * v2y - ry * v2x) / det;
            const t = (v1x * ry - v1y * rx) / det;
            if (s >= 0 && s <= 1 && t >= 0 && t <= 1) {
              return { drawing: d, handle: 'body' };
            }
          }
        }
      } else if (d.type === 'trendline') {
        const x1 = this.timeToX(d.p1.time);
        const y1 = this.priceToY(d.p1.price);
        const x2 = this.timeToX(d.p2.time);
        const y2 = this.priceToY(d.p2.price);
        if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
          if (distToSegment(px, py, x1, y1, x2, y2) <= 7) {
            return { drawing: d, handle: 'body' };
          }
        }
      } else if (d.type === 'fib') {
        const x1 = this.timeToX(d.p1.time);
        const y1 = this.priceToY(d.p1.price);
        const x2 = this.timeToX(d.p2.time);
        const y2 = this.priceToY(d.p2.price);
        if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
          const minX = Math.min(x1, x2);
          const maxX = Math.max(x1, x2);
          const minY = Math.min(y1, y2);
          const maxY = Math.max(y1, y2);
          if (px >= minX - 6 && px <= maxX + 6 && py >= minY - 6 && py <= maxY + 6) {
            return { drawing: d, handle: 'body' };
          }
        }
      } else if (d.type === 'circle') {
        const x1 = this.timeToX(d.p1.time);
        const y1 = this.priceToY(d.p1.price);
        const x2 = this.timeToX(d.p2.time);
        const y2 = this.priceToY(d.p2.price);
        if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
          const r = Math.hypot(x2 - x1, y2 - y1);
          const dist = Math.hypot(px - x1, py - y1);
          if (Math.abs(dist - r) <= 8 || dist <= r) {
            return { drawing: d, handle: 'body' };
          }
        }
      } else if (d.type === 'brush' || d.type === 'polyline') {
        const pts = d.points;
        for (let j = 0; j < pts.length - 1; j++) {
          const x1 = this.timeToX(pts[j].time);
          const y1 = this.priceToY(pts[j].price);
          const x2 = this.timeToX(pts[j + 1].time);
          const y2 = this.priceToY(pts[j + 1].price);
          if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
            if (distToSegment(px, py, x1, y1, x2, y2) <= 8) {
              return { drawing: d, handle: 'body' };
            }
          }
        }
      } else if (d.type === 'long' || d.type === 'short') {
        const x1 = this.timeToX(d.entry.time);
        const x2 = this.timeToX(d.endTime);
        const yTp = this.priceToY(d.tpPrice);
        const ySl = this.priceToY(d.slPrice);
        if (x1 !== null && x2 !== null && yTp !== null && ySl !== null) {
          const minX = Math.min(x1, x2);
          const maxX = Math.max(x1, x2);
          const minY = Math.min(yTp, ySl);
          const maxY = Math.max(yTp, ySl);
          if (px >= minX - 4 && px <= maxX + 4 && py >= minY - 4 && py <= maxY + 4) {
            return { drawing: d, handle: 'body' };
          }
        }
      }
    }

    void plotWidth;
    return null;
  }

  requestRender() {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.render();
    });
  }

  render() {
    const { width, height, plotWidth, plotHeight } = this.getPlotBounds();
    if (width <= 0 || height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.canvas.style.width = `${width}px`;
      this.canvas.style.height = `${height}px`;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotWidth, plotHeight);
    ctx.clip();

    const isLight = store.settings.theme === 'light';
    this._drawVisibleHighLow(ctx, plotWidth, plotHeight, isLight);

    let marqueeRect = null;
    if (this.marquee) {
      marqueeRect = {
        minX: Math.min(this.marquee.startX, this.marquee.curX),
        maxX: Math.max(this.marquee.startX, this.marquee.curX),
        minY: Math.min(this.marquee.startY, this.marquee.curY),
        maxY: Math.max(this.marquee.startY, this.marquee.curY),
      };
    }

    const list = store.settings.drawingsVisible ? store.getDrawings(this.pane.symbol) : [];
    for (const d of list) {
      const inMarquee = marqueeRect && this._isDrawingInRect(d, marqueeRect.minX, marqueeRect.minY, marqueeRect.maxX, marqueeRect.maxY);
      this._drawItem(ctx, d, store.isSelected(d.id) || Boolean(inMarquee), plotWidth);
    }
    if (this.draft) {
      this._drawItem(ctx, this.draft, true, plotWidth, true);
    }

    ctx.restore();

    // Draw marquee selection box while Ctrl+dragging (spans candlestick + RSI panes)
    if (marqueeRect) {
      const mw = marqueeRect.maxX - marqueeRect.minX;
      const mh = marqueeRect.maxY - marqueeRect.minY;
      if (mw >= 2 || mh >= 2) {
        ctx.save();
        ctx.fillStyle = 'rgba(41, 98, 255, 0.14)';
        ctx.fillRect(marqueeRect.minX, marqueeRect.minY, mw, mh);
        ctx.strokeStyle = '#5b8cff';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(
          Math.round(marqueeRect.minX) + 0.5,
          Math.round(marqueeRect.minY) + 0.5,
          Math.round(mw),
          Math.round(mh)
        );
        ctx.restore();
      }
    }

    // Draw right-edge price pills for horizontal lines & horizontal channels (outside clip so they sit cleanly on the price axis)
    if (store.settings.drawingsVisible) {
      for (const d of list) {
        if (d.type === 'hline') {
          this._drawHlinePriceTag(ctx, d.price, d.color, plotWidth, width, plotHeight);
        } else if (d.type === 'hchannel') {
          this._drawHlinePriceTag(ctx, d.price1, d.color, plotWidth, width, plotHeight);
          this._drawHlinePriceTag(ctx, d.price2, d.color, plotWidth, width, plotHeight);
        }
      }
    }
    if (this.draft && this.draft.type === 'hchannel') {
      this._drawHlinePriceTag(ctx, this.draft.price1, this.draft.color, plotWidth, width, plotHeight);
      this._drawHlinePriceTag(ctx, this.draft.price2, this.draft.color, plotWidth, width, plotHeight);
    }

    // Close the bottom-right corner gap where right price scale and bottom time scale meet
    const tsHeight = this.pane.chart?.timeScale()?.height?.() || 26;
    const chartAreaBottom = height - tsHeight;
    this._drawRsiAxisLabels(ctx, plotWidth, width, plotHeight, chartAreaBottom, isLight);
    try {
      const borderY = Math.round(chartAreaBottom) + 0.5;
      const borderX = Math.round(plotWidth) + 0.5;
      ctx.save();
      ctx.strokeStyle = isLight ? '#e0e3eb' : '#2a2e39';
      ctx.lineWidth = 1;
      ctx.beginPath();
      // Extend bottom time-axis top border all the way to the right edge
      ctx.moveTo(plotWidth, borderY);
      ctx.lineTo(width, borderY);
      // Extend right price-axis left border all the way to the bottom edge
      ctx.moveTo(borderX, chartAreaBottom);
      ctx.lineTo(borderX, height);
      ctx.stroke();
      ctx.restore();
    } catch {}

    // Custom dashed crosshair + AutoCAD-style hollow pickbox (identical across candlestick & RSI panes)
    const crosshairColor = isLight ? '#434651' : '#bac3cb';
    if (this.pointerPos && !this.isPanning) {
      const { x, y } = this.pointerPos;
      if (x >= 0 && y >= 0 && x <= width && y <= height) {
        const inMainPlot = x <= plotWidth && y <= plotHeight;
        const inChartArea = x <= plotWidth && y <= chartAreaBottom;
        const isCursorMode = store.activeTool === 'cursor';
        const isCtrlSelect = isCursorMode && (this.ctrlPressed || Boolean(this.marquee));
        const showPickbox = isCursorMode && !isCtrlSelect;
        const px = Math.round(x) + 0.5;
        const py = Math.round(y) + 0.5;
        const half = 5; // ~10x10px pickbox (~70% of 14px)
        const bx = Math.round(x) - half + 0.5;
        const by = Math.round(y) - half + 0.5;
        const size = half * 2 - 1;
        const bounds = { width, height, plotWidth, plotHeight };
        const onAxisResize = !this.dragState && !this.draft && !this.marquee &&
          (this._isVerticalResizeZone(x, y, bounds) ||
           this._isHorizontalResizeZone(x, y, bounds) ||
           this._isCornerUiZone(x, y, bounds));

        if (inChartArea && !onAxisResize) {
          ctx.save();
          ctx.strokeStyle = crosshairColor;
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          if (showPickbox) {
            // Stop crosshair rays right at the pickbox border so the interior is completely clear
            if (by > 0) {
              ctx.moveTo(px, 0);
              ctx.lineTo(px, by);
            }
            if (by + size < chartAreaBottom) {
              ctx.moveTo(px, by + size);
              ctx.lineTo(px, chartAreaBottom);
            }
            if (bx > 0) {
              ctx.moveTo(0, py);
              ctx.lineTo(bx, py);
            }
            if (bx + size < plotWidth) {
              ctx.moveTo(bx + size, py);
              ctx.lineTo(plotWidth, py);
            }
          } else {
            // Full crosshair in Ctrl-select mode or drawing mode
            ctx.moveTo(px, 0);
            ctx.lineTo(px, chartAreaBottom);
            ctx.moveTo(0, py);
            ctx.lineTo(plotWidth, py);
          }
          ctx.stroke();
          ctx.restore();
        }

        if (showPickbox && !onAxisResize) {
          const isHit = inMainPlot && store.settings.drawingsVisible && Boolean(this._hitTest(x, y));
          ctx.save();
          if (isHit) {
            ctx.fillStyle = 'rgba(91, 140, 255, 0.14)';
            ctx.fillRect(bx, by, size, size);
          }
          ctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.75)' : 'rgba(0, 0, 0, 0.5)';
          ctx.lineWidth = 2.2;
          ctx.strokeRect(bx, by, size, size);

          ctx.strokeStyle = isHit ? '#2962ff' : crosshairColor;
          ctx.lineWidth = 1.25;
          ctx.strokeRect(bx, by, size, size);
          ctx.restore();
        }
      }
    } else if (this.syncedCrosshair) {
      const { x, y } = this.syncedCrosshair;
      if (x >= 0 && y >= 0 && x <= plotWidth && y <= plotHeight) {
        const px = Math.round(x) + 0.5;
        const py = Math.round(y) + 0.5;
        ctx.save();
        ctx.strokeStyle = crosshairColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, chartAreaBottom);
        ctx.moveTo(0, py);
        ctx.lineTo(plotWidth, py);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  _drawRsiAxisLabels(ctx, plotWidth, totalWidth, plotHeight, chartAreaBottom, isLight) {
    const rsiSeries = this.pane.rsiSeries;
    if (!rsiSeries) return;
    const paneTop = plotHeight + 1;
    const paneH = chartAreaBottom - paneTop;
    if (paneH < 24) return;

    const axisW = totalWidth - plotWidth;
    if (axisW < 20) return;

    ctx.save();
    ctx.beginPath();
    ctx.rect(plotWidth, paneTop, axisW, paneH);
    ctx.clip();

    // Draw clean 100.00, 50.00, 0.00 axis labels only
    const levels = [100, 50, 0];
    ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isLight ? '#434651' : '#b2b5be';

    for (const lv of levels) {
      const relY = rsiSeries.priceToCoordinate(lv);
      if (relY === null || relY === undefined) continue;
      const y = paneTop + relY;
      if (y < paneTop + 4 || y > chartAreaBottom - 4) continue;
      ctx.fillText(lv.toFixed(2), plotWidth + 8, Math.round(y) + 0.5);
    }

    // Draw single live purple RSI value pill
    const rsiData = this.pane.rsiData;
    const latestCandle = this.pane.candles[this.pane.candles.length - 1];
    const liveVal = latestCandle ? this.pane.rsiMap?.get(latestCandle.time) : rsiData?.[rsiData.length - 1]?.value;
    if (liveVal !== undefined && liveVal !== null) {
      const relY = rsiSeries.priceToCoordinate(liveVal);
      if (relY !== null && relY !== undefined) {
        const y = Math.max(paneTop + 10, Math.min(chartAreaBottom - 10, paneTop + relY));
        const tagH = 18;
        ctx.fillStyle = '#b388ff';
        ctx.fillRect(plotWidth, y - tagH / 2, axisW, tagH);
        ctx.fillStyle = '#ffffff';
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(liveVal.toFixed(2), plotWidth + 8, y + 0.5);
      }
    }

    // Draw hover crosshair RSI value pill when pointer is inside the RSI pane
    if (this.pointerPos && !this.isPanning) {
      const { x, y } = this.pointerPos;
      if (x >= 0 && x <= plotWidth && y > paneTop && y < chartAreaBottom) {
        const hoverVal = rsiSeries.coordinateToPrice(y - paneTop);
        if (hoverVal !== null && hoverVal !== undefined && Number.isFinite(hoverVal)) {
          const tagH = 18;
          const cy = Math.max(paneTop + 9, Math.min(chartAreaBottom - 9, y));
          ctx.fillStyle = isLight ? '#131722' : '#2a2e39';
          ctx.fillRect(plotWidth, cy - tagH / 2, axisW, tagH);
          ctx.fillStyle = '#ffffff';
          ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(hoverVal.toFixed(2), plotWidth + 8, cy + 0.5);
        }
      }
    }

    ctx.restore();
  }

  _drawVisibleHighLow(ctx, plotWidth, plotHeight, isLight) {
    const candles = this.pane.candles;
    if (!candles || candles.length === 0 || !this.pane.chart) return;
    const range = this.pane.chart.timeScale().getVisibleLogicalRange();
    if (!range) return;

    const fromIdx = Math.max(0, Math.floor(range.from));
    const toIdx = Math.min(candles.length - 1, Math.ceil(range.to));
    if (fromIdx > toIdx) return;

    let maxHigh = -Infinity;
    let maxTime = null;
    let minLow = Infinity;
    let minTime = null;
    for (let i = fromIdx; i <= toIdx; i++) {
      const c = candles[i];
      if (c.high > maxHigh) {
        maxHigh = c.high;
        maxTime = c.time;
      }
      if (c.low < minLow) {
        minLow = c.low;
        minTime = c.time;
      }
    }
    if (!Number.isFinite(maxHigh) || !Number.isFinite(minLow)) return;

    const yHigh = this.priceToY(maxHigh);
    const yLow = this.priceToY(minLow);
    const xHigh = maxTime !== null ? this.timeToX(maxTime) : null;
    const xLow = minTime !== null ? this.timeToX(minTime) : null;
    const prec = this.pane.pricePrecision;

    const lineColor = isLight ? 'rgba(110, 118, 130, 0.35)' : 'rgba(160, 168, 180, 0.35)';
    const labelColor = isLight ? 'rgba(95, 102, 114, 0.82)' : 'rgba(186, 195, 203, 0.75)';

    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'right';

    if (yHigh !== null && yHigh >= 0 && yHigh <= plotHeight) {
      const py = Math.round(yHigh) + 0.5;
      ctx.strokeStyle = lineColor;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(plotWidth, py);
      ctx.stroke();
      ctx.setLineDash([]);

      // Delicate micro-triangle positioned just above the high wick (never overlaps candle)
      if (xHigh !== null && xHigh >= 0 && xHigh <= plotWidth) {
        const mx = Math.round(xHigh) + 0.5;
        const tipY = py - 3;
        ctx.fillStyle = labelColor;
        ctx.beginPath();
        ctx.moveTo(mx, tipY);
        ctx.lineTo(mx - 3, tipY - 4);
        ctx.lineTo(mx + 3, tipY - 4);
        ctx.closePath();
        ctx.fill();
      }

      ctx.fillStyle = labelColor;
      ctx.textBaseline = py < 16 ? 'top' : 'bottom';
      ctx.fillText(`H ${formatPrice(maxHigh, prec)}`, plotWidth - 6, py < 16 ? py + 3 : py - 3);
    }

    if (yLow !== null && yLow >= 0 && yLow <= plotHeight) {
      const py = Math.round(yLow) + 0.5;
      ctx.strokeStyle = lineColor;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(plotWidth, py);
      ctx.stroke();
      ctx.setLineDash([]);

      // Delicate micro-triangle positioned just below the low wick (never overlaps candle)
      if (xLow !== null && xLow >= 0 && xLow <= plotWidth) {
        const mx = Math.round(xLow) + 0.5;
        const tipY = py + 3;
        ctx.fillStyle = labelColor;
        ctx.beginPath();
        ctx.moveTo(mx, tipY);
        ctx.lineTo(mx - 3, tipY + 4);
        ctx.lineTo(mx + 3, tipY + 4);
        ctx.closePath();
        ctx.fill();
      }

      ctx.fillStyle = labelColor;
      ctx.textBaseline = py > plotHeight - 16 ? 'bottom' : 'top';
      ctx.fillText(`L ${formatPrice(minLow, prec)}`, plotWidth - 6, py > plotHeight - 16 ? py - 3 : py + 3);
    }

    ctx.restore();
  }

  _drawHlinePriceTag(ctx, price, color, plotWidth, totalWidth, plotHeight) {
    const y = this.priceToY(price);
    if (y === null || y < 0 || y > plotHeight) return;
    const label = formatPrice(price, this.pane.pricePrecision);
    const tagW = totalWidth - plotWidth;
    const tagH = 18;

    ctx.save();
    ctx.fillStyle = color || '#2962ff';
    ctx.fillRect(plotWidth, y - tagH / 2, tagW, tagH);
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, plotWidth + tagW / 2, y + 0.5);
    ctx.restore();
  }

  _strokeWithOutline(ctx, color, lw) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.stroke();
  }

  _drawItem(ctx, d, selected, plotWidth, isDraft = false) {
    const color = d.color || '#2962ff';
    const lw = d.lineWidth || 2;

    if (d.type === 'hline') {
      const y = this.priceToY(d.price);
      if (y === null) return;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotWidth, y);
      this._strokeWithOutline(ctx, color, lw);

      if (selected) {
        this._drawHandle(ctx, plotWidth * 0.5, y, color);
      }
      ctx.restore();
      return;
    }

    if (d.type === 'hchannel') {
      const y1 = this.priceToY(d.price1);
      const y2 = this.priceToY(d.price2);
      if (y1 === null || y2 === null) return;

      const topY = Math.min(y1, y2);
      const botY = Math.max(y1, y2);

      ctx.save();
      ctx.fillStyle = hexToRgba(color, 0.12);
      ctx.fillRect(0, topY, plotWidth, botY - topY);

      ctx.beginPath();
      ctx.moveTo(0, y1);
      ctx.lineTo(plotWidth, y1);
      ctx.moveTo(0, y2);
      ctx.lineTo(plotWidth, y2);
      this._strokeWithOutline(ctx, color, lw);

      if (selected) {
        this._drawHandle(ctx, plotWidth * 0.5, y1, color);
        this._drawHandle(ctx, plotWidth * 0.5, y2, color);
      }
      ctx.restore();
      return;
    }

    if (d.type === 'channel') {
      if (isDraft && d.step === 1) {
        const x1 = this.timeToX(d.p1.time);
        const y1 = this.priceToY(d.p1.price);
        const x2 = this.timeToX(d.p2.time);
        const y2 = this.priceToY(d.p2.price);
        if (x1 === null || y1 === null || x2 === null || y2 === null) return;
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        this._strokeWithOutline(ctx, hexToRgba(color, 0.85), Math.max(1, lw * 0.8));
        ctx.setLineDash([]);
        this._drawHandle(ctx, x1, y1, color);
        this._drawHandle(ctx, x2, y2, color);
        ctx.restore();
        return;
      }

      const ch = this._getChannelScreenCoords(d);
      if (!ch) return;
      const { x1, y1, x2, y2, x1a, y1a, x2a, y2a, x1b, y1b, x2b, y2b } = ch;

      ctx.save();
      // Fill perpendicular symmetric rectangle/parallelogram
      ctx.fillStyle = hexToRgba(color, 0.12);
      ctx.beginPath();
      ctx.moveTo(x1a, y1a);
      ctx.lineTo(x2a, y2a);
      ctx.lineTo(x2b, y2b);
      ctx.lineTo(x1b, y1b);
      ctx.closePath();
      ctx.fill();

      // Two perpendicular-offset symmetric parallel lines (no center line)
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1a, y1a);
      ctx.lineTo(x2a, y2a);
      ctx.moveTo(x1b, y1b);
      ctx.lineTo(x2b, y2b);
      this._strokeWithOutline(ctx, color, lw);

      if (selected && !isDraft) {
        this._drawHandle(ctx, x1, y1, color);
        this._drawHandle(ctx, x2, y2, color);
        this._drawHandle(ctx, (x1a + x2a) / 2, (y1a + y2a) / 2, color);
        this._drawHandle(ctx, (x1b + x2b) / 2, (y1b + y2b) / 2, color);
      }
      ctx.restore();
      return;
    }

    if (d.type === 'trendline') {
      const x1 = this.timeToX(d.p1.time);
      const y1 = this.priceToY(d.p1.price);
      const x2 = this.timeToX(d.p2.time);
      const y2 = this.priceToY(d.p2.price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      this._strokeWithOutline(ctx, color, lw);

      if (selected) {
        this._drawHandle(ctx, x1, y1, color);
        this._drawHandle(ctx, x2, y2, color);
      }
      ctx.restore();
      return;
    }

    if (d.type === 'polyline') {
      const pts = d.points || [];
      const screenPts = [];
      for (const p of pts) {
        const sx = this.timeToX(p.time);
        const sy = this.priceToY(p.price);
        if (sx !== null && sy !== null) screenPts.push({ x: sx, y: sy });
      }
      if (screenPts.length === 0) return;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (screenPts.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(screenPts[0].x, screenPts[0].y);
        for (let i = 1; i < screenPts.length; i++) {
          ctx.lineTo(screenPts[i].x, screenPts[i].y);
        }
        this._strokeWithOutline(ctx, color, lw);
      }

      // Live rubber-band preview segment while drafting
      if (isDraft && d.previewPt) {
        const px = this.timeToX(d.previewPt.time);
        const py = this.priceToY(d.previewPt.price);
        const last = screenPts[screenPts.length - 1];
        if (px !== null && py !== null && last) {
          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(last.x, last.y);
          ctx.lineTo(px, py);
          this._strokeWithOutline(ctx, hexToRgba(color, 0.8), lw);
          ctx.restore();
        }
      }

      if (selected || isDraft) {
        for (const sp of screenPts) {
          this._drawHandle(ctx, sp.x, sp.y, color);
        }
      }
      ctx.restore();
      return;
    }

    if (d.type === 'fib') {
      const x1 = this.timeToX(d.p1.time);
      const y1 = this.priceToY(d.p1.price);
      const x2 = this.timeToX(d.p2.time);
      const y2 = this.priceToY(d.p2.price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return;

      const leftX = Math.min(x1, x2);
      const rightX = Math.max(x1, x2);
      const boxW = Math.max(rightX - leftX, 40);
      const pStart = d.p1.price;
      const pEnd = d.p2.price;
      const pDiff = pStart - pEnd;

      ctx.save();
      // Diagonal reference line
      ctx.strokeStyle = store.settings.theme === 'light'
        ? 'rgba(67, 70, 81, 0.45)'
        : 'rgba(209, 212, 220, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw fills between levels
      for (let i = 0; i < FIB_LEVELS.length - 1; i++) {
        const curP = pEnd + pDiff * FIB_LEVELS[i].level;
        const nextP = pEnd + pDiff * FIB_LEVELS[i + 1].level;
        const curY = this.priceToY(curP);
        const nextY = this.priceToY(nextP);
        if (curY !== null && nextY !== null) {
          ctx.fillStyle = FIB_LEVELS[i].fill;
          ctx.fillRect(leftX, Math.min(curY, nextY), boxW, Math.abs(nextY - curY));
        }
      }

      // Draw level lines and labels
      ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      for (const lv of FIB_LEVELS) {
        const priceAt = pEnd + pDiff * lv.level;
        const ly = this.priceToY(priceAt);
        if (ly === null) continue;
        const lvLw = lv.level === 0 || lv.level === 1 || lv.level === 0.618 ? Math.max(1.5, lw * 0.8) : 1;
        ctx.beginPath();
        ctx.moveTo(leftX, ly);
        ctx.lineTo(leftX + boxW, ly);
        this._strokeWithOutline(ctx, lv.color, lvLw);

        ctx.fillStyle = lv.color;
        ctx.fillText(`${lv.level} (${formatPrice(priceAt, this.pane.pricePrecision)})`, leftX + 4, ly - 2);
      }

      if (selected) {
        this._drawHandle(ctx, x1, y1, color);
        this._drawHandle(ctx, x2, y2, color);
      }
      ctx.restore();
      return;
    }

    if (d.type === 'circle') {
      const x1 = this.timeToX(d.p1.time);
      const y1 = this.priceToY(d.p1.price);
      const x2 = this.timeToX(d.p2.time);
      const y2 = this.priceToY(d.p2.price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return;

      const r = Math.hypot(x2 - x1, y2 - y1);
      ctx.save();
      ctx.fillStyle = hexToRgba(color, 0.14);
      ctx.beginPath();
      ctx.arc(x1, y1, r, 0, Math.PI * 2);
      ctx.fill();
      this._strokeWithOutline(ctx, color, lw);

      if (selected) {
        ctx.strokeStyle = hexToRgba(color, 0.5);
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);
        this._drawHandle(ctx, x1, y1, color);
        this._drawHandle(ctx, x2, y2, color);
      }
      ctx.restore();
      return;
    }

    if (d.type === 'brush') {
      const pts = d.points;
      if (!pts || pts.length < 2) return;
      const screenPts = [];
      for (const p of pts) {
        const sx = this.timeToX(p.time);
        const sy = this.priceToY(p.price);
        if (sx !== null && sy !== null) screenPts.push({ x: sx, y: sy });
      }
      if (screenPts.length < 2) return;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(screenPts[0].x, screenPts[0].y);
      for (let i = 1; i < screenPts.length - 1; i++) {
        const midX = (screenPts[i].x + screenPts[i + 1].x) / 2;
        const midY = (screenPts[i].y + screenPts[i + 1].y) / 2;
        ctx.quadraticCurveTo(screenPts[i].x, screenPts[i].y, midX, midY);
      }
      const last = screenPts[screenPts.length - 1];
      ctx.lineTo(last.x, last.y);
      this._strokeWithOutline(ctx, color, lw);

      if (selected && !isDraft) {
        this._drawHandle(ctx, screenPts[0].x, screenPts[0].y, color);
        this._drawHandle(ctx, last.x, last.y, color);
      }
      ctx.restore();
      return;
    }

    if (d.type === 'long' || d.type === 'short') {
      const x1 = this.timeToX(d.entry.time);
      const x2 = this.timeToX(d.endTime);
      const yEntry = this.priceToY(d.entry.price);
      const yTp = this.priceToY(d.tpPrice);
      const ySl = this.priceToY(d.slPrice);
      if (x1 === null || x2 === null || yEntry === null || yTp === null || ySl === null) return;

      const leftX = Math.min(x1, x2);
      const boxW = Math.max(Math.abs(x2 - x1), 24);
      const isLong = d.type === 'long';

      const profitDiff = isLong ? d.tpPrice - d.entry.price : d.entry.price - d.tpPrice;
      const lossDiff = isLong ? d.entry.price - d.slPrice : d.slPrice - d.entry.price;
      const profitPct = (profitDiff / d.entry.price) * 100;
      const lossPct = (lossDiff / d.entry.price) * 100;
      const rr = lossDiff > 0 ? profitDiff / lossDiff : 0;

      ctx.save();

      // Profit zone (Green)
      const tpTop = Math.min(yEntry, yTp);
      const tpH = Math.abs(yEntry - yTp);
      ctx.fillStyle = 'rgba(8, 153, 129, 0.22)';
      ctx.fillRect(leftX, tpTop, boxW, tpH);
      ctx.beginPath();
      ctx.rect(leftX, tpTop, boxW, tpH);
      this._strokeWithOutline(ctx, 'rgba(8, 153, 129, 0.9)', 1);

      // Loss zone (Red)
      const slTop = Math.min(yEntry, ySl);
      const slH = Math.abs(yEntry - ySl);
      ctx.fillStyle = 'rgba(242, 54, 69, 0.22)';
      ctx.fillRect(leftX, slTop, boxW, slH);
      ctx.beginPath();
      ctx.rect(leftX, slTop, boxW, slH);
      this._strokeWithOutline(ctx, 'rgba(242, 54, 69, 0.9)', 1);

      // Entry divider line (uses user selected color)
      ctx.beginPath();
      ctx.moveTo(leftX, yEntry);
      ctx.lineTo(leftX + boxW, yEntry);
      this._strokeWithOutline(ctx, color, Math.max(1.5, lw * 0.8));

      // Labels
      const cx = leftX + boxW / 2;
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // TP badge
      const prec = this.pane.pricePrecision;
      const tpText = `Target: +${formatPrice(profitDiff, prec)} (+${profitPct.toFixed(2)}%)`;
      this._drawBadge(ctx, cx, isLong ? yTp - 11 : yTp + 11, tpText, '#089981');

      // SL badge
      const slText = `Stop: -${formatPrice(lossDiff, prec)} (-${lossPct.toFixed(2)}%)`;
      this._drawBadge(ctx, cx, isLong ? ySl + 11 : ySl - 11, slText, '#f23645');

      // Entry / R:R badge
      const isLight = store.settings.theme === 'light';
      const tag = isLong ? 'LONG' : 'SHORT';
      const rrText = `${tag}  ${formatPrice(d.entry.price, prec)}  |  R:R ${rr.toFixed(2)}`;
      this._drawBadge(ctx, cx, yEntry, rrText, isLight ? '#ffffff' : '#1e222d', color, isLight ? '#131722' : '#ffffff');

      if (selected) {
        this._drawHandle(ctx, cx, yTp, '#089981');
        this._drawHandle(ctx, cx, ySl, '#f23645');
        this._drawHandle(ctx, x1, yEntry, color);
        this._drawHandle(ctx, x2, yEntry, color);
      }

      ctx.restore();
    }
  }

  _drawBadge(ctx, cx, cy, text, bgColor, borderColor = null, textColor = '#ffffff') {
    const padX = 7;
    const h = 18;
    const w = ctx.measureText(text).width + padX * 2;
    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.beginPath();
    ctx.roundRect(cx - w / 2, cy - h / 2, w, h, 3);
    ctx.fill();
    if (borderColor) {
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = textColor;
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
  }

  _drawHandle(ctx, x, y, color) {
    ctx.save();
    ctx.fillStyle = store.settings.theme === 'light' ? '#ffffff' : '#131722';
    ctx.strokeStyle = color || '#2962ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
