const store = new Map();
const inflight = new Map();

/**
 * Short-lived in-memory cache with request de-duplication and stale fallback.
 * If a refresh fails and older data is still inside the stale window, the older data is returned.
 */
export async function cached(key, ttlMs, loader, { staleMs = 24 * 60 * 60 * 1000, label = key } = {}) {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && hit.expiresAt > now) return hit.value;
  if (inflight.has(key)) return inflight.get(key);

  const request = (async () => {
    try {
      const value = await loader();
      const savedAt = Date.now();
      store.set(key, {
        value,
        savedAt,
        expiresAt: savedAt + ttlMs,
        staleUntil: savedAt + ttlMs + staleMs,
      });
      return value;
    } catch (err) {
      const fallback = store.get(key);
      if (fallback && fallback.staleUntil > Date.now()) {
        console.warn(`[cache] ${label}: refresh failed, using cached data (${err.message})`);
        return fallback.value;
      }
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, request);
  return request;
}
