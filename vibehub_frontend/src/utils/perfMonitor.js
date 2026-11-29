// Lightweight performance instrumentation for navigation latency, chunk download time,
// API response time, and route render time. Exposed on window.__VIBEHUB_PERF__ for inspection.

const MAX_ENTRIES = 100;

class PerfMonitor {
  constructor() {
    this.navigations = [];
    this.chunks = [];
    this.apis = [];
    this.renders = [];
    this.activeNav = null;
  }

  startNavigation(toPath) {
    this.activeNav = {
      path: toPath,
      startTime: performance.now(),
      timestamp: Date.now(),
    };
    try {
      performance.mark(`vh-nav-start:${toPath}`);
    } catch {
      // Ignore performance API errors
    }
  }

  endNavigation(path) {
    if (!this.activeNav || this.activeNav.path !== path) return null;
    const duration = Math.round((performance.now() - this.activeNav.startTime) * 100) / 100;
    const entry = {
      path,
      durationMs: duration,
      timestamp: this.activeNav.timestamp,
    };
    this.navigations.push(entry);
    if (this.navigations.length > MAX_ENTRIES) this.navigations.shift();
    this.activeNav = null;

    try {
      performance.mark(`vh-nav-end:${path}`);
      performance.measure(`vh-nav:${path}`, `vh-nav-start:${path}`, `vh-nav-end:${path}`);
    } catch {
      // Ignore
    }
    return entry;
  }

  recordChunk(routeKey, durationMs, cached = false) {
    const entry = {
      route: routeKey,
      durationMs: Math.round(durationMs * 100) / 100,
      cached,
      timestamp: Date.now(),
    };
    this.chunks.push(entry);
    if (this.chunks.length > MAX_ENTRIES) this.chunks.shift();
    return entry;
  }

  recordApi(method, url, status, durationMs) {
    const entry = {
      method: method?.toUpperCase() || 'GET',
      url,
      status,
      durationMs: Math.round(durationMs * 100) / 100,
      timestamp: Date.now(),
    };
    this.apis.push(entry);
    if (this.apis.length > MAX_ENTRIES) this.apis.shift();
    return entry;
  }

  recordRender(routeKey, durationMs) {
    const entry = {
      route: routeKey,
      durationMs: Math.round(durationMs * 100) / 100,
      timestamp: Date.now(),
    };
    this.renders.push(entry);
    if (this.renders.length > MAX_ENTRIES) this.renders.shift();
    return entry;
  }

  getSummary() {
    const avg = (arr, key) =>
      arr.length ? Math.round((arr.reduce((s, x) => s + x[key], 0) / arr.length) * 100) / 100 : 0;

    return {
      navigationCount: this.navigations.length,
      avgNavigationMs: avg(this.navigations, 'durationMs'),
      lastNavigations: this.navigations.slice(-10),
      chunks: this.chunks.slice(-10),
      avgApiMs: avg(this.apis, 'durationMs'),
      lastApis: this.apis.slice(-10),
      renders: this.renders.slice(-10),
    };
  }
}

export const perfMonitor = new PerfMonitor();

if (typeof window !== 'undefined') {
  window.__VIBEHUB_PERF__ = perfMonitor;
}

export default perfMonitor;
