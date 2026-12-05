// Technical indicators matching TradingView calculations (with O(1) incremental live updates)

export function toVolumeSeriesData(candles) {
  return candles.map((c) => ({
    time: c.time,
    value: c.volume,
    color: c.close >= c.open ? 'rgba(38, 166, 154, 0.45)' : 'rgba(239, 83, 80, 0.45)',
  }));
}

export function toSingleVolumePoint(c) {
  return {
    time: c.time,
    value: c.volume,
    color: c.close >= c.open ? 'rgba(38, 166, 154, 0.45)' : 'rgba(239, 83, 80, 0.45)',
  };
}

/**
 * Computes RSI using Wilder's RMA (exact TradingView ta.rsi formula).
 * Returns { data: [{ time, value }], state } so live ticks update in O(1).
 */
export function computeRSIWithState(candles, period = 14) {
  const data = [];
  if (!candles || candles.length <= period) {
    return { data, state: null };
  }

  let gainSum = 0;
  let lossSum = 0;

  for (let i = 1; i <= period; i++) {
    const change = candles[i].close - candles[i - 1].close;
    if (change >= 0) gainSum += change;
    else lossSum -= change;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  let prevAvgGain = avgGain;
  let prevAvgLoss = avgLoss;

  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  data.push({ time: candles[period].time, value: Number(firstRsi.toFixed(2)) });

  for (let i = period + 1; i < candles.length; i++) {
    prevAvgGain = avgGain;
    prevAvgLoss = avgLoss;
    const change = candles[i].close - candles[i - 1].close;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    data.push({ time: candles[i].time, value: Number(rsi.toFixed(2)) });
  }

  const lastIdx = candles.length - 1;
  const state = {
    period,
    lastTime: candles[lastIdx].time,
    lastClose: candles[lastIdx].close,
    prevClose: candles[lastIdx - 1].close,
    avgGain,
    avgLoss,
    prevAvgGain,
    prevAvgLoss,
  };

  return { data, state };
}

/**
 * O(1) incremental RSI update for real-time WebSocket ticks.
 */
export function updateRSIIncremental(state, candle) {
  if (!state) return null;
  const { period } = state;

  if (candle.time === state.lastTime) {
    // Updating current open candle: recompute from prevAvgGain/prevAvgLoss & prevClose
    const change = candle.close - state.prevClose;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    state.avgGain = (state.prevAvgGain * (period - 1) + gain) / period;
    state.avgLoss = (state.prevAvgLoss * (period - 1) + loss) / period;
    state.lastClose = candle.close;
  } else if (candle.time > state.lastTime) {
    // New candle opened: commit previous candle's final state
    state.prevAvgGain = state.avgGain;
    state.prevAvgLoss = state.avgLoss;
    state.prevClose = state.lastClose;
    state.lastTime = candle.time;
    state.lastClose = candle.close;

    const change = candle.close - state.prevClose;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    state.avgGain = (state.prevAvgGain * (period - 1) + gain) / period;
    state.avgLoss = (state.prevAvgLoss * (period - 1) + loss) / period;
  } else {
    return null;
  }

  const rsi = state.avgLoss === 0 ? 100 : 100 - 100 / (1 + state.avgGain / state.avgLoss);
  return { time: candle.time, value: Number(rsi.toFixed(2)) };
}

export function computeRSI(candles, period = 14) {
  return computeRSIWithState(candles, period).data;
}
