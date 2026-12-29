import { auth } from './firebase';

async function authHeaders() {
  const user = auth.currentUser;
  if (!user) throw new Error('Bạn cần đăng nhập để thực hiện thao tác này.');
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = await authHeaders();
  const res = await fetch(path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    throw new Error(data?.error || `Lỗi HTTP ${res.status}`);
  }
  return data;
}

/**
 * Start a streaming NDJSON test run and emit each parsed event via onEvent.
 */
export async function streamRun(path, body, onEvent, signal) {
  const headers = await authHeaders();
  const res = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {}),
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = `Lỗi HTTP ${res.status}`;
    try {
      const d = JSON.parse(text);
      if (d?.error) msg = d.error;
    } catch {}
    throw new Error(msg);
  }
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        onEvent(JSON.parse(trimmed));
      } catch {}
    }
  }
  if (buf.trim()) {
    try {
      onEvent(JSON.parse(buf.trim()));
    } catch {}
  }
}
