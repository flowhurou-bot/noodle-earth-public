const pollMs = 120_000;
const dayMs = 86_400_000;
const pauseKey = 'noodle-earth-bowls-pause-until';
const databaseName = 'noodle-earth-bowls-v1';
const endpoint = '/api/bowls';
type EventRow = { id: string; pending: 0 | 1 };
type Ledger = {
  record(id: string): Promise<number>;
  count(): Promise<number>;
  pending(): Promise<string[]>;
  acknowledge(ids: string[]): Promise<void>;
};

function valueOf<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function databaseLedger(): Promise<Ledger> {
  const request = indexedDB.open(databaseName, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('events', { keyPath: 'id' }).createIndex('pending', 'pending');
  };
  return valueOf(request).then(database => {
    async function write<T>(operation: (store: IDBObjectStore) => Promise<T>) {
      const transaction = database.transaction('events', 'readwrite');
      const done = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      const result = await Promise.all([operation(transaction.objectStore('events')), done]);
      return result[0];
    }
    const read = () => database.transaction('events', 'readonly').objectStore('events');
    return {
      record: id => write(store => new Promise<number>((resolve, reject) => {
        // Keep the read, optional insert, and count in the same transaction.
        const found = store.get(id);
        found.onerror = () => reject(found.error);
        found.onsuccess = () => {
          if (!found.result) store.add({ id, pending: 1 } satisfies EventRow);
          valueOf(store.count()).then(resolve, reject);
        };
      })),
      count: () => valueOf(read().count()),
      pending: () => valueOf(read().index('pending').getAllKeys(1, 12)).then(keys => keys as string[]),
      acknowledge: ids => write(async store => {
        await Promise.all(ids.map(id => valueOf(store.put({ id, pending: 0 } satisfies EventRow))));
      }),
    };
  });
}

function memoryLedger(): Ledger {
  const events = new Set<string>();
  const queue = new Set<string>();
  return {
    async record(id) {
      if (!events.has(id)) { events.add(id); queue.add(id); }
      return events.size;
    },
    async count() { return events.size; },
    async pending() { return Array.from(queue).slice(0, 12); },
    async acknowledge(ids) { for (const id of ids) queue.delete(id); },
  };
}

export function mountBowlCounter(panel: HTMLElement) {
  const world = panel.querySelector<HTMLElement>('[data-world-bowls]')!;
  const personal = panel.querySelector<HTMLElement>('[data-personal-bowls]')!;
  const format = new Intl.NumberFormat(undefined);
  let local: Promise<Ledger>;
  try { local = databaseLedger().catch(() => memoryLedger()); }
  catch { local = Promise.resolve(memoryLedger()); }
  let fallback: Ledger | undefined;
  let worldTotal = -1;
  let personalTotal = 0;
  let inFlight = false;
  let wakeTimer = 0;
  let readAfter = 0;
  let writeAfter = 0;
  let backoff = 1_000;
  let pauseUntil = 0;
  const pollDelay = () => pollMs + Math.round(Math.random() * 15_000);

  function storedPause() {
    try { return Number(localStorage.getItem(pauseKey)) || 0; }
    catch { return 0; }
  }

  function pauseForQuota() {
    const now = Date.now();
    pauseUntil = (Math.floor(now / dayMs) + 1) * dayMs + Math.round(Math.random() * 60_000);
    try { localStorage.setItem(pauseKey, String(pauseUntil)); }
    catch { /* This tab still remembers the pause. */ }
    return pauseUntil - now;
  }

  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(databaseName) : undefined;

  function showPersonal(value: number) {
    personalTotal = Math.max(personalTotal, value);
    personal.textContent = format.format(personalTotal);
  }

  function showWorld(value: unknown) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid total');
    if (value <= worldTotal) return;
    worldTotal = value;
    world.textContent = format.format(value);
  }

  function clearWake() {
    if (wakeTimer) clearTimeout(wakeTimer);
    wakeTimer = 0;
  }

  function wake(delay = 0) {
    clearWake();
    if (document.hidden || !navigator.onLine) return;
    pauseUntil = Math.max(pauseUntil, storedPause());
    delay = Math.max(delay, pauseUntil - Date.now());
    wakeTimer = window.setTimeout(() => {
      wakeTimer = 0;
      void sync();
    }, delay);
  }

  async function sync() {
    if (inFlight || document.hidden || !navigator.onLine) return;
    inFlight = true;
    let next = pollDelay();
    try {
      const ledger = await local;
      const pending = await ledger.pending();
      const inMemory = fallback ? await fallback.pending() : [];
      const now = Date.now();
      if (document.hidden || !navigator.onLine) return;
      const ids = now >= writeAfter ? [...pending, ...inMemory].slice(0, 12) : [];
      if (ids.length || now >= readAfter) {
        const response = await fetch(endpoint, {
          method: ids.length ? 'POST' : 'GET',
          ...(ids.length ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: ids }) } : {}),
          signal: AbortSignal.timeout(8_000),
        });
        const contentType = response.headers.get('Content-Type') ?? '';
        const json = contentType.includes('application/json');
        if (!response.ok || !json) {
          const error = json ? await response.json() : undefined;
          if (error?.error === 'rate_limited') {
            writeAfter = Date.now() + Math.max(1, Math.min(600, Number(error.retryAfter) || 0)) * 1_000;
            next = Math.min(pollMs, writeAfter - Date.now());
            return;
          }
          // Cloudflare can reject the request before Pages Functions runs.
          // With Pages Fail open, the API route can fall back to static HTML.
          const staticFallback = contentType.includes('text/html') && (response.ok || response.status === 404);
          if (error?.error === 'quota' || response.status === 429 || staticFallback ||
              (!json && /\b1027\b/.test(await response.text()))) {
            next = pauseForQuota();
            return;
          }
          throw new Error('Counter request failed');
        }
        const result = await response.json();
        showWorld(result.total);
        if (ids.length) {
          if (!Array.isArray(result.accepted)) throw new Error('Invalid acknowledgment');
          const acknowledged = new Set(result.accepted as unknown[]);
          await ledger.acknowledge(pending.filter(id => acknowledged.has(id)));
          await fallback?.acknowledge(inMemory.filter(id => acknowledged.has(id)));
          writeAfter = Date.now() + Math.max(1, Math.min(600, Number(result.retryAfter) || 0)) * 1_000;
        }
        readAfter = Date.now() + pollDelay();
      }
      backoff = 1_000;
      if (pending.length || inMemory.length) next = Math.min(pollMs, Math.max(1_000, writeAfter - Date.now()));
      else next = Math.max(1_000, readAfter - Date.now());
    } catch {
      next = backoff;
      const retryAt = Date.now() + next;
      readAfter = Math.max(readAfter, retryAt);
      writeAfter = Math.max(writeAfter, retryAt);
      backoff = Math.min(pollMs, 2 * backoff);
    } finally {
      inFlight = false;
      wake(next);
    }
  }

  async function refreshPersonal() {
    try { showPersonal(await (await local).count() + (await fallback?.count() ?? 0)); } catch { /* Keep the last value. */ }
  }
  if (channel) channel.onmessage = () => { void refreshPersonal(); wake(); };
  window.addEventListener('online', () => {
    readAfter = 0;
    wake();
  });
  window.addEventListener('offline', clearWake);
  window.addEventListener('storage', event => { if (event.key === pauseKey) wake(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearWake();
    else { void refreshPersonal(); wake(); }
  });
  panel.hidden = false;
  void refreshPersonal();
  wake();

  return {
    completed() {
      queueMicrotask(async () => {
        const id = crypto.randomUUID();
        try {
          const ledger = await local;
          showPersonal(await ledger.record(id) + (await fallback?.count() ?? 0));
        } catch {
          fallback ??= memoryLedger();
          await fallback.record(id);
          showPersonal(personalTotal + 1);
        }
        channel?.postMessage(null);
        wake(250);
      });
    },
  };
}
