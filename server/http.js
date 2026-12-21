const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export async function fetchWithTimeout(url, { timeoutMs = 9000, headers = {}, method = 'GET', body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method,
      body,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'en-US,en;q=0.9',
        ...headers,
      },
      signal: controller.signal,
      redirect: 'follow',
    });
  } catch (err) {
    if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw new Error(`Request timed out after ${timeoutMs} ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function describeErrorBody(text) {
  if (!text) return '';
  try {
    const data = JSON.parse(text);
    const detail =
      data?.chart?.error?.description ||
      data?.finance?.error?.description ||
      data?.error?.description ||
      (typeof data?.error === 'string' ? data.error : '') ||
      '';
    return detail ? `: ${detail}` : '';
  } catch {
    return '';
  }
}

export async function getJson(url, { timeoutMs = 9000, headers = {} } = {}) {
  const res = await fetchWithTimeout(url, {
    timeoutMs,
    headers: { Accept: 'application/json, text/plain, */*', ...headers },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status}${describeErrorBody(text)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export async function getText(url, { timeoutMs = 9000, headers = {} } = {}) {
  const res = await fetchWithTimeout(url, {
    timeoutMs,
    headers: { Accept: 'application/rss+xml, application/xml, text/xml, text/plain, */*', ...headers },
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.text();
}
