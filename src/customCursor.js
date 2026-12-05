// GPU-accelerated pixel-sharp custom cursor overlay (immune to Chromium viewport-edge cursor fallback)

function buildCursors(isLight) {
  const fill = isLight ? '#111318' : '#ffffff';
  const stroke = isLight ? '#ffffff' : '#000000';

  return {
    arrow: {
      ox: 2,
      oy: 1,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18" shape-rendering="geometricPrecision"><path d="M2 1.5 L2 15.2 L5.5 11.8 L8 16.5 L9.8 15.5 L7.3 10.8 L12.2 10.8 Z" fill="${fill}" stroke="${stroke}" stroke-width="1.35" stroke-linejoin="round"/></svg>`,
    },
    'ns-resize': {
      ox: 10,
      oy: 10,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" shape-rendering="geometricPrecision"><path d="M10 1.5 L14 6 H11.4 V14 H14 L10 18.5 L6 14 H8.6 V6 H6 Z" fill="${fill}" stroke="${stroke}" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
    },
    'ew-resize': {
      ox: 10,
      oy: 10,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" shape-rendering="geometricPrecision"><path d="M1.5 10 L6 6 V8.6 H14 V6 L18.5 10 L14 14 V11.4 H6 V14 Z" fill="${fill}" stroke="${stroke}" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
    },
    grabbing: {
      ox: 12,
      oy: 12,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" shape-rendering="geometricPrecision"><path d="M7.5 11.2a1.5 1.5 0 0 1 3 0v-.8a1.5 1.5 0 0 1 3 0v-.4a1.5 1.5 0 0 1 3 0v.8a1.5 1.5 0 0 1 2.7.9v4a5.7 5.7 0 0 1-5.7 5.7h-2.7a4.8 4.8 0 0 1-3.6-1.6l-2.7-3.4a1.4 1.4 0 0 1 2-1.8l1 1.1v-4.5z" fill="${fill}" stroke="${stroke}" stroke-width="1.35" stroke-linejoin="round"/></svg>`,
    },
  };
}

let CURSORS = buildCursors(false);
let activeTheme = 'dark';

const el = document.getElementById('custom-cursor');
let currentMode = null;
let lastX = -100;
let lastY = -100;
let visible = false;
let chartOverride = null; // null | 'none' | 'ns-resize' | 'ew-resize' | 'grabbing' | 'arrow'

function applyMode(mode, forceRefresh = false) {
  if (!el) return;
  if (!visible || mode === 'none') {
    el.classList.add('hidden');
    currentMode = mode;
    return;
  }
  const spec = CURSORS[mode] || CURSORS.arrow;
  if (currentMode !== mode || forceRefresh) {
    currentMode = mode;
    el.innerHTML = spec.svg;
  }
  el.classList.remove('hidden');
  const tx = Math.round(lastX - spec.ox);
  const ty = Math.round(lastY - spec.oy);
  el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
}

export function isOverUiOverlay(target) {
  if (!target || typeof target.closest !== 'function') return true;
  if (
    target.closest('.top-bar') ||
    target.closest('.left-toolbar') ||
    target.closest('.tool-flyout') ||
    target.closest('.drawing-prop-bar') ||
    target.closest('.symbol-modal') ||
    target.closest('.price-unit-badge') ||
    target.closest('.currency-popup') ||
    target.closest('.legend-ind') ||
    target.closest('.legend-collapse-btn') ||
    target.closest('.update-toast')
  ) {
    return true;
  }
  return !target.closest('.chart-host');
}

export function setCursorTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  if (activeTheme === next) return;
  activeTheme = next;
  CURSORS = buildCursors(next === 'light');
  if (currentMode && currentMode !== 'none') {
    applyMode(currentMode, true);
  }
}

export function setChartCursor(mode) {
  chartOverride = mode;
  applyMode(mode ?? 'arrow');
}

export function initCustomCursor() {
  if (!el) return;

  window.addEventListener(
    'pointermove',
    (e) => {
      lastX = e.clientX;
      lastY = e.clientY;
      visible = true;

      if (chartOverride === 'grabbing') {
        applyMode('grabbing');
        return;
      }

      if (isOverUiOverlay(e.target)) {
        applyMode('arrow');
      } else {
        applyMode(chartOverride ?? 'none');
      }
    },
    true
  );

  document.addEventListener('mouseleave', () => {
    visible = false;
    el.classList.add('hidden');
  });

  window.addEventListener('blur', () => {
    visible = false;
    chartOverride = null;
    el.classList.add('hidden');
  });
}
