const publicOrigin = 'https://noodle-earth.pages.dev';
const bucketSeconds = 600;
const maxPerBucket = 120;
const maxEvents = 12;
const maxBytes = 1024;
const readCacheSeconds = 75;
const daySeconds = 86_400;
const eventId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function edgeCache(origin, waitUntil) {
  const cache = globalThis.caches?.default;
  return {
    async get(key) {
      try { return await cache?.match(origin + '/api/bowls?cache=' + key); }
      catch { return undefined; }
    },
    put(key, data, ttl) {
      if (cache && waitUntil) waitUntil(cache.put(origin + '/api/bowls?cache=' + key,
        json(data, 200, { 'Cache-Control': 'public, max-age=' + ttl })).catch(() => {}));
    },
  };
}

function quotaResponse(retryAfter) {
  return json({ error: 'quota', retryAfter }, 503, { 'Retry-After': String(retryAfter) });
}

function rateResponse(retryAfter) {
  return json({ error: 'rate_limited', retryAfter }, 429, { 'Retry-After': String(retryAfter) });
}

function isCapacityError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return /daily row (read|write) limit|free tier.*(limit|quota)|SQLITE_FULL|database(?: or disk)? is full|(?:database|storage).*(?:size limit|limit reached)|maximum database size/i.test(message);
}

async function readEvents(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > maxBytes) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let content = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    content += decoder.decode(value, { stream: true });
  }
  const data = JSON.parse(content + decoder.decode());
  const ids = data?.events;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > maxEvents ||
    !ids.every(id => typeof id === 'string' && eventId.test(id))) return null;
  return [...new Set(ids)];
}

async function quotaSubject(address, bucket, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(bucket + ':' + address));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function onRequest({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const test = env.BOWLS_TEST_MODE === '1' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.pathname !== '/api/bowls' || (url.origin !== publicOrigin && !test)) return json({ error: 'not_found' }, 404);
  const post = request.method === 'POST';
  if (request.method !== 'GET' && !post) return json({ error: 'method' }, 405, { Allow: 'GET, POST' });
  if (post && (request.headers.get('Origin') !== url.origin ||
      request.headers.get('Sec-Fetch-Site') === 'cross-site')) return json({ error: 'origin' }, 403);
  if (post && request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    return json({ error: 'type' }, 415);
  }
  const database = env.NOODLE_BOWLS;
  if (!database || !env.BOWL_RATE_SECRET) return json({ error: 'unavailable' }, 503);
  const seconds = Math.floor(Date.now() / 1000);
  const untilReset = daySeconds - seconds % daySeconds;
  const quotaKey = 'quota-' + Math.floor(seconds / daySeconds);
  const edge = edgeCache(url.origin, test ? undefined : waitUntil);
  try {
    if (await edge.get(quotaKey)) return quotaResponse(untilReset);
    const total = database.prepare('SELECT bowls AS total FROM bowl_total WHERE singleton = 1');
    if (!post) {
      const cached = await edge.get('total');
      const result = cached ? await cached.json() : await total.first();
      if (!cached) edge.put('total', result, readCacheSeconds);
      return json(result, 200, { 'Cache-Control': test ? 'no-store' : 'private, max-age=45' });
    }
    const address = test ? 'isolated-local-test' : request.headers.get('CF-Connecting-IP');
    if (!address) return json({ error: 'unavailable' }, 503);
    let events;
    try { events = await readEvents(request); } catch { /* Rejected below. */ }
    if (!events) return json({ error: 'events' }, 400);

    const bucket = Math.floor(seconds / bucketSeconds);
    const subject = await quotaSubject(address, bucket, env.BOWL_RATE_SECRET);
    const untilBucketReset = bucketSeconds - seconds % bucketSeconds;
    const rateKey = 'rate-' + subject;
    if (await edge.get(rateKey)) return rateResponse(untilBucketReset);
    const insert = database.prepare(`
      INSERT OR IGNORE INTO bowl_events (event_id)
      SELECT ? WHERE COALESCE((SELECT used FROM bowl_quota WHERE bucket = ? AND subject = ?), 0) < ?
    `);
    const charge = database.prepare(`
      INSERT INTO bowl_quota (bucket, subject, used)
      SELECT ?, ?, 1 WHERE changes() = 1
      ON CONFLICT (bucket, subject) DO UPDATE SET used = used + 1
    `);
    const statements = events.flatMap(id => [
      insert.bind(id, bucket, subject, maxPerBucket),
      charge.bind(bucket, subject),
    ]);
    const placeholders = events.map(() => '?').join(', ');
    const known = database.prepare('SELECT event_id FROM bowl_events WHERE event_id IN (' + placeholders + ')').bind(...events);
    const expired = database.prepare('DELETE FROM bowl_quota WHERE bucket < ?').bind(bucket - 1);
    const results = await database.batch([expired, ...statements, known, total]);
    const accepted = results.at(-2).results.map(row => row.event_id);
    const retryAfter = accepted.length < events.length ? untilBucketReset : 0;
    if (retryAfter) edge.put(rateKey, {}, retryAfter);
    return json({ ...results.at(-1).results[0], accepted, retryAfter });
  } catch (error) {
    if (isCapacityError(error)) {
      edge.put(quotaKey, {}, untilReset);
      return quotaResponse(untilReset);
    }
    return json({ error: 'unavailable' }, 503);
  }
}
