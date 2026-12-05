// Binance Public Market Data API (Global/US-accessible data-api.binance.vision primary + fallback)

const REST_BASES = [
  'https://data-api.binance.vision/api/v3',
  'https://api.binance.com/api/v3',
];
const WS_BASES = [
  'wss://data-stream.binance.vision/ws',
  'wss://stream.binance.com:9443/ws',
];

async function fetchWithFallback(path) {
  let lastErr = null;
  for (const base of REST_BASES) {
    try {
      const res = await fetch(`${base}${path}`);
      if (res.ok) return res;
      lastErr = new Error(`Binance API error ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Market data fetch failed');
}

export async function fetchUsdKrwRate() {
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD');
    if (!res.ok) return null;
    const data = await res.json();
    const rate = data?.rates?.KRW;
    return typeof rate === 'number' && rate > 500 ? rate : null;
  } catch {
    return null;
  }
}

export function parseKline(k) {
  return {
    time: Math.floor(Number(k[0]) / 1000),
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
  };
}

export async function fetchKlines(symbol, interval, { limit = 1000, endTime, startTime } = {}) {
  const params = new URLSearchParams({
    symbol: symbol.toUpperCase(),
    interval,
    limit: String(limit),
  });
  if (endTime !== undefined) params.set('endTime', String(endTime));
  if (startTime !== undefined) params.set('startTime', String(startTime));

  const res = await fetchWithFallback(`/klines?${params.toString()}`);
  const raw = await res.json();
  return raw.map(parseKline);
}

export function mergeCandles(existing, incoming) {
  if (!existing.length) return incoming.slice().sort((a, b) => a.time - b.time);
  if (!incoming.length) return existing;

  const map = new Map();
  for (const c of existing) map.set(c.time, c);
  for (const c of incoming) map.set(c.time, c);

  const merged = Array.from(map.values());
  merged.sort((a, b) => a.time - b.time);
  return merged;
}

// Fetch all active Binance Spot USDT pairs sorted by 24h quote volume
let cachedMarketList = null;
let cachedMarketTime = 0;

export async function fetchBinanceMarketList(forceRefresh = false) {
  if (!forceRefresh && cachedMarketList && Date.now() - cachedMarketTime < 60_000) {
    return cachedMarketList;
  }
  const res = await fetchWithFallback('/ticker/24hr');
  const raw = await res.json();

  const items = raw
    .filter((t) => t.symbol.endsWith('USDT') && parseFloat(t.lastPrice) > 0 && parseFloat(t.quoteVolume) > 0)
    .map((t) => ({
      symbol: t.symbol,
      baseAsset: t.symbol.slice(0, -4),
      quoteAsset: 'USDT',
      market: 'BINANCE',
      category: 'crypto',
      price: parseFloat(t.lastPrice),
      changePercent: parseFloat(t.priceChangePercent),
      quoteVolume: parseFloat(t.quoteVolume),
    }))
    .sort((a, b) => b.quoteVolume - a.quoteVolume);

  cachedMarketList = items;
  cachedMarketTime = Date.now();
  return items;
}

// Shared WebSocket hub for kline streams (1 socket per active symbol+interval)
class KlineStreamManager {
  constructor() {
    this.streams = new Map(); // `${symbol}_${interval}` -> { ws, listeners, reconnectTimer, closed }
    this.statusListeners = new Set();
    this.connectionState = 'connecting';
  }

  onStatus(fn) {
    this.statusListeners.add(fn);
    fn(this.connectionState);
    return () => this.statusListeners.delete(fn);
  }

  setConnectionState(state) {
    if (this.connectionState === state) return;
    this.connectionState = state;
    for (const fn of this.statusListeners) fn(state);
  }

  subscribe(symbol, interval, callback) {
    const sym = symbol.toUpperCase();
    const key = `${sym}_${interval}`;
    let entry = this.streams.get(key);
    if (!entry) {
      entry = {
        key,
        symbol: sym,
        interval,
        ws: null,
        listeners: new Set(),
        reconnectTimer: null,
        closed: false,
        backoff: 300,
        wsIdx: 0,
      };
      this.streams.set(key, entry);
      this._connect(entry);
    }
    entry.listeners.add(callback);

    return () => {
      entry.listeners.delete(callback);
      if (entry.listeners.size === 0) {
        entry.closed = true;
        if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
        if (entry.ws) {
          try {
            entry.ws.close();
          } catch {}
        }
        this.streams.delete(key);
      }
    };
  }

  _connect(entry) {
    if (entry.closed) return;
    const base = WS_BASES[entry.wsIdx % WS_BASES.length];
    const url = `${base}/${entry.symbol.toLowerCase()}@kline_${entry.interval}`;
    const ws = new WebSocket(url);
    entry.ws = ws;

    ws.onopen = () => {
      entry.backoff = 300;
      this.setConnectionState('connected');
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (!msg.k) return;
        const k = msg.k;
        const candle = {
          time: Math.floor(Number(k.t) / 1000),
          open: parseFloat(k.o),
          high: parseFloat(k.h),
          low: parseFloat(k.l),
          close: parseFloat(k.c),
          volume: parseFloat(k.v),
          isClosed: Boolean(k.x),
        };
        for (const fn of entry.listeners) fn(candle);
      } catch {}
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };

    ws.onclose = () => {
      if (entry.closed) return;
      this.setConnectionState('disconnected');
      entry.wsIdx = (entry.wsIdx + 1) % WS_BASES.length;
      const delay = entry.backoff;
      entry.backoff = Math.min(entry.backoff * 1.5, 15000);
      entry.reconnectTimer = setTimeout(() => this._connect(entry), delay);
    };
  }
}

export const klineStream = new KlineStreamManager();

// 24hr Ticker stream for header bar
export function subscribeTicker24h(symbol, onUpdate) {
  const sym = (symbol || 'BTCUSDT').toUpperCase();
  let ws = null;
  let closed = false;
  let timer = null;
  let wsIdx = 0;

  fetchWithFallback(`/ticker/24hr?symbol=${sym}`)
    .then((r) => r.json())
    .then((d) => {
      if (!closed && d.lastPrice) {
        onUpdate({
          symbol: sym,
          price: parseFloat(d.lastPrice),
          changePercent: parseFloat(d.priceChangePercent),
          high24h: parseFloat(d.highPrice),
          low24h: parseFloat(d.lowPrice),
          volume24h: parseFloat(d.volume),
        });
      }
    })
    .catch(() => {});

  function connect() {
    if (closed) return;
    const base = WS_BASES[wsIdx % WS_BASES.length];
    ws = new WebSocket(`${base}/${sym.toLowerCase()}@ticker`);
    ws.onmessage = (evt) => {
      try {
        const d = JSON.parse(evt.data);
        onUpdate({
          symbol: sym,
          price: parseFloat(d.c),
          changePercent: parseFloat(d.P),
          high24h: parseFloat(d.h),
          low24h: parseFloat(d.l),
          volume24h: parseFloat(d.v),
        });
      } catch {}
    };
    ws.onclose = () => {
      if (!closed) {
        wsIdx = (wsIdx + 1) % WS_BASES.length;
        timer = setTimeout(connect, 1500);
      }
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };
  }

  connect();

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    if (ws) {
      try {
        ws.close();
      } catch {}
    }
  };
}
