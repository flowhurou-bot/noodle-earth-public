import type { WebGLRenderer } from 'three';

type PerformanceStage = 'physics' | 'geometry' | 'packing' | 'cleaning' | 'renderSubmit';
type Times = Record<PerformanceStage, number>;
const stages: PerformanceStage[] = ['physics', 'geometry', 'packing', 'cleaning', 'renderSubmit'];
const maxFrames = 360;
const newTimes = (): Times => ({ physics: 0, geometry: 0, packing: 0, cleaning: 0, renderSubmit: 0 });

function summarize(values: number[]) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const round = (value: number) => Math.round(value * 100) / 100;
  const middle = Math.floor(sorted.length / 2);
  return {
    median: round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2),
    p95: round(sorted[Math.ceil(sorted.length * .95) - 1]),
    max: round(sorted[sorted.length - 1]),
  };
}

export function makePerformanceMonitor(renderer: WebGLRenderer, gl: WebGL2RenderingContext,
  readNoodles: () => { strands: number; awake: number }) {
  const { canvas } = gl as WebGL2RenderingContext & { canvas: HTMLCanvasElement };
  function heapBytes() {
    return (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
  }
  function environment() {
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      userAgent: navigator.userAgent, platform: navigator.platform,
      logicalCores: navigator.hardwareConcurrency, devicePixelRatio,
      cssViewport: { width: canvas.clientWidth, height: canvas.clientHeight },
      drawingBuffer: { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight },
      rendererPixelRatio: renderer.getPixelRatio(), transmissionResolutionScale: renderer.transmissionResolutionScale,
      renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
      vendor: gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
      version: gl.getParameter(gl.VERSION),
      preserveDrawingBuffer: gl.getContextAttributes()?.preserveDrawingBuffer,
    };
  }
  function counters() {
    const { calls, triangles } = renderer.info.render;
    return { calls, triangles, ...renderer.info.memory, ...readNoodles() };
  }
  let times: Times | undefined;
  let previous: number | undefined;
  let capture: {
    label: string; requested: number; phases: string[];
    frames: number[]; timings: Times[]; counters: ReturnType<typeof counters>[];
    heapStartBytes: number | null; heapEndBytes: number | null;
  } | undefined;
  let frameMs = 0;
  let completed: (() => void) | undefined;

  return {
    start(label = 'manual', count = 120, onComplete?: () => void) {
      completed = onComplete;
      const requested = Number.isFinite(count) ? Math.max(1, Math.min(maxFrames, Math.floor(count))) : 120;
      capture = { label, requested, phases: [], frames: [], timings: [], counters: [],
        heapStartBytes: heapBytes(), heapEndBytes: null };
      previous = undefined;
      times = undefined;
    },
    begin(now: number) {
      if (!capture || capture.frames.length >= capture.requested) return;
      if (previous !== undefined) {
        times = newTimes();
        frameMs = now - previous;
      }
      previous = now;
    },
    measure<T>(stage: PerformanceStage, run: () => T): T {
      if (!times) return run();
      const start = performance.now();
      try { return run(); }
      finally { times[stage] += performance.now() - start; }
    },
    end(phase: string) {
      if (!capture || !times) return;
      capture.frames.push(frameMs);
      capture.timings.push(times);
      capture.counters.push(counters());
      capture.phases.push(phase);
      times = undefined;
      if (capture.frames.length === capture.requested) {
        capture.heapEndBytes = heapBytes();
        completed?.();
        completed = undefined;
      }
    },
    report() {
      if (!capture) return null;
      const { label, phases, requested, frames, timings, counters, heapStartBytes, heapEndBytes } = capture;
      function stats(indices: number[]) {
        const selected = indices.map(index => frames[index]);
        const total = selected.reduce((sum, value) => sum + value, 0);
        const first = counters[indices[0]];
        const ranges = first && Object.fromEntries(Object.keys(first).map(key => {
          const values = indices.map(index => counters[index][key as keyof typeof first]);
          return [key, { min: Math.min(...values), max: Math.max(...values) }];
        }));
        return {
          frames: selected.length,
          fps: total > 0 ? Math.round(selected.length * 1000 / total * 10) / 10 : null,
          frameMs: summarize(selected),
          cpuMs: Object.fromEntries(stages.map(stage => [stage, summarize(indices.map(index => timings[index][stage]))])),
          counters: ranges,
        };
      }
      const indices = frames.map((_, index) => index);
      const breaks = Object.fromEntries([...new Set(phases)].map(phase => [
        phase, stats(indices.filter(index => phases[index] === phase)),
      ]));
      return { label, ...stats(indices), byPhase: breaks, complete: frames.length === requested,
        heapStartBytes, heapEndBytes, environment: environment() };
    },
    counters,
  };
}

export function mountPerformanceControls(stage: HTMLElement, monitor: ReturnType<typeof makePerformanceMonitor>) {
  const panel = document.createElement('details');
  panel.className = 'performance-panel';
  const summary = document.createElement('summary');
  summary.textContent = '開発用の計測';
  const record = document.createElement('button');
  record.type = 'button';
  record.textContent = '記録';
  const save = document.createElement('button');
  save.type = 'button';
  save.textContent = 'JSONを保存';
  save.disabled = true;
  const status = document.createElement('span');
  status.setAttribute('aria-live', 'polite');
  panel.append(summary, record, save, status);
  stage.append(panel);

  record.addEventListener('click', () => {
    record.disabled = true;
    save.disabled = true;
    status.textContent = '最大360フレームを記録中';
    monitor.start('device', 360, () => {
      const report = monitor.report();
      record.disabled = false;
      save.disabled = false;
      status.textContent = report?.fps ? `${report.fps} fps` : '記録完了';
    });
    panel.open = false;
  });
  save.addEventListener('click', () => {
    const report = monitor.report();
    if (!report?.complete) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `noodle-earth-performance-${Date.now()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
