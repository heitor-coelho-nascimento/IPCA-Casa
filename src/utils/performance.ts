/**
 * IPCA-Casa: Diagnóstico Leve de Desempenho via Performance API e Web Vitals.
 *
 * Privacidade e Segurança:
 * - Nunca registra senhas, tokens, e-mails, UIDs ou valores financeiros.
 * - Emite resumo consolidado no console exclusivamente em ambiente de desenvolvimento (DEV).
 */

export type PerfMilestone =
  | 'app_init'
  | 'auth_init_start'
  | 'auth_session_start'
  | 'auth_ready'
  | 'auth_ready_resolved'
  | 'auth_session_ready'
  | 'login_start'
  | 'login_complete'
  | 'billing_check_start'
  | 'billing_check_complete'
  | 'billing_me_start'
  | 'billing_me_ready'
  | 'essential_data_start'
  | 'essential_data_ready'
  | 'firestore_essential_start'
  | 'dashboard_essential_ready'
  | 'secondary_data_start'
  | 'secondary_data_ready'
  | 'dashboard_shell_ready'
  | 'dashboard_interactive';

export interface PerfMeasurement {
  name: string;
  durationMs: number;
  recordedAt: number;
}

export interface WebVitalSnapshot {
  lcpMs: number | null;
  inpMs: number | null;
  cls: number | null;
  ttfbMs: number | null;
}

const isDevEnv = (): boolean => {
  try {
    return Boolean(
      typeof import.meta !== 'undefined' &&
        (import.meta as { env?: { DEV?: boolean } }).env?.DEV
    );
  } catch {
    return false;
  }
};

const hasPerfApi = (): boolean =>
  typeof performance !== 'undefined' &&
  typeof performance.mark === 'function' &&
  typeof performance.measure === 'function';

const measurements: PerfMeasurement[] = [];
const webVitals: WebVitalSnapshot = {
  lcpMs: null,
  inpMs: null,
  cls: null,
  ttfbMs: null,
};

let vitalsStarted = false;
let devSummaryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleDevSummaryLog(): void {
  if (!isDevEnv() || typeof window === 'undefined') return;
  if (devSummaryTimer !== null) {
    clearTimeout(devSummaryTimer);
  }
  devSummaryTimer = setTimeout(() => {
    devSummaryTimer = null;
    if (measurements.length === 0) return;
    const rows = measurements.slice(-15).map((m) => ({
      etapa: m.name,
      duracaoMs: Number(m.durationMs.toFixed(1)),
    }));
    console.groupCollapsed('[IPCA-Casa Perf] Resumo de desempenho (somente DEV)');
    console.table(rows);
    console.info('[IPCA-Casa Perf] Web Vitals:', {
      LCP_ms: webVitals.lcpMs !== null ? Number(webVitals.lcpMs.toFixed(1)) : null,
      INP_ms: webVitals.inpMs !== null ? Number(webVitals.inpMs.toFixed(1)) : null,
      CLS: webVitals.cls !== null ? Number(webVitals.cls.toFixed(4)) : null,
      TTFB_ms: webVitals.ttfbMs !== null ? Number(webVitals.ttfbMs.toFixed(1)) : null,
    });
    console.groupEnd();
  }, 1500);
}

export function markPerf(milestone: PerfMilestone): void {
  if (!hasPerfApi()) return;
  try {
    performance.mark(`ipca:${milestone}`);
  } catch {
    // Ignora navegadores sem suporte completo a User Timing
  }
}

export function measurePerf(
  label: string,
  startMilestone: PerfMilestone,
  endMilestone: PerfMilestone
): number | null {
  if (!hasPerfApi()) return null;
  try {
    const startName = `ipca:${startMilestone}`;
    const endName = `ipca:${endMilestone}`;
    if (
      performance.getEntriesByName(startName, 'mark').length === 0 ||
      performance.getEntriesByName(endName, 'mark').length === 0
    ) {
      return null;
    }
    const measureName = `ipca:measure:${label}`;
    const entry = performance.measure(measureName, startName, endName);
    const durationMs =
      entry && typeof entry.duration === 'number' && Number.isFinite(entry.duration)
        ? Math.max(0, entry.duration)
        : 0;
    measurements.push({
      name: label,
      durationMs,
      recordedAt: Date.now(),
    });
    if (measurements.length > 60) {
      measurements.splice(0, measurements.length - 60);
    }
    scheduleDevSummaryLog();
    return durationMs;
  } catch {
    return null;
  }
}

export function recordPerfDuration(label: string, durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  measurements.push({
    name: label,
    durationMs,
    recordedAt: Date.now(),
  });
  if (measurements.length > 60) {
    measurements.splice(0, measurements.length - 60);
  }
  scheduleDevSummaryLog();
}

export function getPerfSnapshot(): {
  measurements: PerfMeasurement[];
  webVitals: WebVitalSnapshot;
} {
  return {
    measurements: [...measurements],
    webVitals: { ...webVitals },
  };
}

export function resetPerfMetrics(): void {
  measurements.length = 0;
  webVitals.lcpMs = null;
  webVitals.inpMs = null;
  webVitals.cls = null;
  webVitals.ttfbMs = null;
}

export function reportPerfSummaryInDev(): void {
  scheduleDevSummaryLog();
}

export function initWebVitalsObserver(): void {
  if (vitalsStarted || typeof window === 'undefined') return;
  vitalsStarted = true;

  // TTFB via Navigation Timing
  try {
    const navEntries = performance.getEntriesByType?.('navigation') as
      | PerformanceNavigationTiming[]
      | undefined;
    if (navEntries && navEntries.length > 0) {
      const nav = navEntries[0];
      if (Number.isFinite(nav.responseStart) && nav.responseStart >= 0) {
        webVitals.ttfbMs = nav.responseStart;
      }
    }
  } catch {
    // ignore
  }

  if (typeof PerformanceObserver === 'undefined') return;

  // LCP
  try {
    const lcpObs = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last && Number.isFinite(last.startTime)) {
        webVitals.lcpMs = last.startTime;
      }
    });
    lcpObs.observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {
    // ignore unsupported observer type
  }

  // CLS
  try {
    let clsValue = 0;
    const clsObs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
        if (!shift.hadRecentInput && typeof shift.value === 'number') {
          clsValue += shift.value;
          webVitals.cls = clsValue;
        }
      }
    });
    clsObs.observe({ type: 'layout-shift', buffered: true });
  } catch {
    // ignore unsupported observer type
  }

  // INP (approx via event timing)
  try {
    let maxInteraction = 0;
    const inpObs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (typeof entry.duration === 'number' && entry.duration > maxInteraction) {
          maxInteraction = entry.duration;
          webVitals.inpMs = maxInteraction;
        }
      }
    });
    inpObs.observe({ type: 'event', buffered: true });
  } catch {
    // ignore unsupported observer type
  }
}
