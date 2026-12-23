export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status}). Try again.`;
    throw new ApiError(message, res.status);
  }
  return data as T;
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 20000): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('The server took too long to answer. Try again.', 0);
    }
    throw new ApiError('Cannot reach the Market Pulse server. Check your connection and try again.', 0);
  } finally {
    window.clearTimeout(timer);
  }
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    window.dispatchEvent(new Event('market-pulse-auth-expired'));
  }
  return parseResponse<T>(res);
}

export function apiGet<T>(path: string, timeoutMs = 20000): Promise<T> {
  return request<T>(path, {}, timeoutMs);
}

export function apiSend<T>(
  path: string,
  method: 'POST' | 'PUT' | 'DELETE' | 'PATCH',
  body?: unknown,
  timeoutMs = 20000
): Promise<T> {
  return request<T>(
    path,
    {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    timeoutMs
  );
}

// Sends an image file as the raw request body (used by the portfolio screenshot import).
export async function apiUpload<T>(path: string, file: Blob, contentType: string): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 90000);
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': contentType },
      body: file,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('Reading the screenshot took too long. Try again.', 0);
    }
    throw new ApiError('Cannot reach the Market Pulse server. Check your connection and try again.', 0);
  } finally {
    window.clearTimeout(timer);
  }
  if (res.status === 401) {
    window.dispatchEvent(new Event('market-pulse-auth-expired'));
  }
  return parseResponse<T>(res);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return 'Something went wrong. Try again.';
}
