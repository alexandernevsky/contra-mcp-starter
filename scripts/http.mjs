const MAX_BYTES = 16 * 1024 * 1024;

export async function withTimeout(timeoutMs, operation) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Timeout must be positive.');
  const controller = new AbortController();
  let timer;
  // Race as well as abort: a custom fetch or stream may ignore the signal.
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs);
  });
  try { return await Promise.race([operation(controller.signal), expired]); }
  catch (error) {
    if (controller.signal.aborted) throw new Error('Contra request timed out. Inspect account state before retrying a mutation.');
    throw error;
  } finally { clearTimeout(timer); }
}

// Discard without waiting for a hostile or stalled body to acknowledge cancellation.
export function discard(body) {
  try { body?.cancel().catch(() => {}); } catch { /* already closed */ }
}

async function readChunk(reader) {
  try { return await reader.read(); }
  catch { throw new Error('Contra response stream failed (body omitted). Inspect account state before retrying a mutation.'); }
}

async function readText(response, signal) {
  if (!response.body) throw new Error('Empty HTTP response.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '', bytes = 0;
  const cancel = () => discard(reader);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await readChunk(reader);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new Error('HTTP response exceeds size limit.');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    signal?.removeEventListener('abort', cancel);
    discard(reader);
    reader.releaseLock();
  }
}

function parseJson(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('Invalid JSON response (body omitted).'); }
}

export async function fetchJson(fetchImpl, url, options, timeoutMs = 30000, label = 'Contra') {
  return withTimeout(timeoutMs, async (signal) => {
    let response;
    try { response = await fetchImpl(url, { ...options, redirect: 'error', signal }); }
    catch { throw new Error(`${label} network request failed.`); }
    if (!response.ok) {
      discard(response.body);
      throw new Error(`${label} failed (HTTP ${response.status}; body omitted).`);
    }
    return parseJson(await readText(response, signal));
  });
}

function responseForId(payload, id) {
  if (!payload || payload.jsonrpc !== '2.0') throw new Error('Invalid JSON-RPC response.');
  if (!Object.hasOwn(payload, 'id')) return undefined;
  if (payload.id !== id) return undefined;
  if (payload.error) {
    const code = Number.isInteger(payload.error.code) ? payload.error.code : 'unknown';
    throw new Error(`Contra JSON-RPC error ${code} (message omitted).`);
  }
  if (!Object.hasOwn(payload, 'result')) throw new Error('JSON-RPC response has no result.');
  return payload;
}

export async function readRpcResponse(response, id, signal) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type === 'application/json') {
    const result = responseForId(parseJson(await readText(response, signal)), id);
    if (!result) throw new Error('JSON-RPC response ID does not match request.');
    return result;
  }
  if (type !== 'text/event-stream') { discard(response.body); throw new Error('Unsupported MCP response content type.'); }
  if (!response.body) throw new Error('Empty MCP stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', bytes = 0, data = [];
  let scanned = 0; // Start of the unread part, so a long line is not searched again on each chunk.
  function line(value) {
    if (value === '') {
      const body = data.join('\n'); data = [];
      return body ? responseForId(parseJson(body), id) : undefined;
    }
    if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''));
    return undefined;
  }
  const cancel = () => discard(reader);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await readChunk(reader);
      bytes += value?.byteLength ?? 0;
      if (bytes > MAX_BYTES) throw new Error('MCP stream exceeds size limit.');
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // Preserve a trailing CR until the next chunk to handle split CRLF.
      const newline = /\r\n|\r(?!$)|\n/g;
      newline.lastIndex = scanned;
      let match, start = 0;
      while ((match = newline.exec(buffer))) {
        const result = line(buffer.slice(start, match.index));
        start = newline.lastIndex;
        if (result) return result;
      }
      buffer = buffer.slice(start);
      scanned = buffer.endsWith('\r') ? buffer.length - 1 : buffer.length;
      if (done) {
        if (buffer) {
          const result = line(buffer.replace(/\r$/, ''));
          if (result) return result;
        }
        const result = line('');
        if (result) return result;
        throw new Error('MCP stream ended without the requested response.');
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    discard(reader);
    reader.releaseLock();
  }
}
