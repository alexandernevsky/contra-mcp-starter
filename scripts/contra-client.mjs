import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertWritable, loginKey, readToken, resolveTokenPath, writeToken } from './token-store.mjs';
import { discard, fetchJson, readRpcResponse, withTimeout } from './http.mjs';
import { MCP_URL, TOKEN_URL, tokenFields } from './oauth.mjs';
import { READ_TOOLS, isReadName } from './policy.mjs';
import { primaryValue } from './result.mjs';

export { MCP_URL, TOKEN_URL };
export const CLIENT_VERSION = '1.2.0';
const SUPPORTED_VERSIONS = ['2025-03-26', '2025-06-18', '2025-11-25'];
const EXPIRY_MARGIN_MS = 60000;
const refreshes = new Map();

class SessionExpiredError extends Error {}

export function getTokenPath() { return resolveTokenPath(); }
export function getTokenData() { return readToken(getTokenPath()); }
export function getAccessToken() { return getTokenData().access_token; }

// Coalesce refreshes for clients sharing a token file in this process.
// Run only one process per token file (refresh tokens may rotate).
export async function refreshAccessToken({ tokenPath = getTokenPath(), fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  const file = path.resolve(tokenPath);
  if (refreshes.has(file)) return refreshes.get(file);
  const pending = refresh(file, fetchImpl, timeoutMs);
  refreshes.set(file, pending);
  try { return await pending; } finally { refreshes.delete(file); }
}

async function refresh(file, fetchImpl, timeoutMs) {
  const previous = readToken(file);
  if (!previous.refresh_token || !previous.client_id) throw new Error('Missing refresh token or client ID. Run the auth command to reconnect.');
  if (previous.resource !== undefined && previous.resource !== MCP_URL) throw new Error('Unexpected OAuth resource. Reconnect.');
  assertWritable(file);
  const body = { grant_type: 'refresh_token', client_id: previous.client_id, refresh_token: previous.refresh_token };
  // Logins saved before 1.2.0 were not bound to a resource, so do not add one to them.
  if (previous.resource === MCP_URL) body.resource = MCP_URL;
  let data;
  try {
    data = await fetchJson(fetchImpl, TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString(),
    }, timeoutMs, 'Token refresh');
  } catch (error) {
    // Another process may have rotated the token first; its saved result is usable.
    const current = readToken(file);
    if (loginKey(current) === loginKey(previous) && current.access_token !== previous.access_token) return current.access_token;
    throw error;
  }
  const { expires_at, expires_in, ...kept } = previous;
  const next = { ...kept, ...tokenFields(data, 'Token refresh'), updated_at: new Date().toISOString() };
  if (!isDeepStrictEqual(readToken(file), previous)) throw new Error('Login changed during refresh. Newer credentials preserved.');
  writeToken(file, next);
  return next.access_token;
}

export class ContraClient {
  // accessToken keeps a credential in memory only: it is never saved or refreshed.
  #accessToken;
  constructor(options = {}) {
    const { tokenPath, accessToken, fetchImpl = fetch, timeoutMs = 30000 } = options;
    if (Object.hasOwn(options, 'accessToken') && (typeof accessToken !== 'string' || !accessToken.trim())) throw new Error('Invalid in-memory access token.');
    this.tokenPath = tokenPath == null ? undefined : path.resolve(tokenPath);
    this.#accessToken = accessToken;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.nextId = 0;
    this.session = undefined;
    this.initializing = undefined;
  }

  currentToken() {
    if (this.#accessToken) return this.#accessToken;
    // Fix the file on first use, so one session never mixes two accounts.
    this.tokenPath ??= resolveTokenPath();
    const data = readToken(this.tokenPath);
    this.login ??= loginKey(data);
    if (loginKey(data) !== this.login) throw new Error('Contra login changed. Create a new client and verify the account.');
    return data.access_token;
  }

  // Returns a token that differs from the rejected one.
  async renewToken(rejected) {
    if (this.#accessToken) throw new Error('Contra MCP HTTP 401. The supplied access token was rejected.');
    const current = this.currentToken();
    if (current === rejected) await refreshAccessToken({ tokenPath: this.tokenPath, fetchImpl: this.fetch, timeoutMs: this.timeoutMs });
    return this.currentToken();
  }

  // `replay: false` marks a request that must be sent at most once.
  async send(method, params, { notification = false, retryOn401 = true, replay = method !== 'tools/call' } = {}) {
    const id = notification ? undefined : ++this.nextId;
    const message = { jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }), ...(notification ? {} : { id }) };
    const token = this.currentToken();
    let result = await this.post(message, token);
    if (result.unauthorized && retryOn401) {
      const renewed = await this.renewToken(token);
      if (!replay) throw new Error('Contra MCP HTTP 401. The login was renewed, but this call was not repeated. Check the account state, then run it again if needed.');
      result = await this.post(message, renewed);
    }
    if (result.unauthorized) throw new Error('Contra MCP HTTP 401. Run the auth command to reconnect.');
    return result.payload?.result;
  }

  // Exactly one HTTP request.
  async post(message, token) {
    const session = this.session;
    return withTimeout(this.timeoutMs, async (signal) => {
      let response;
      try {
        response = await this.fetch(MCP_URL, {
          method: 'POST', redirect: 'error', signal,
          headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
            ...(session?.id ? { 'Mcp-Session-Id': session.id } : {}),
            ...(session ? { 'MCP-Protocol-Version': session.protocolVersion } : {}),
          }, body: JSON.stringify(message),
        });
      } catch { throw new Error('Contra MCP network request failed. No tool call was automatically replayed.'); }
      if (response.status === 401) { discard(response.body); return { unauthorized: true }; }
      if (!response.ok) {
        discard(response.body);
        if (response.status === 404 && session?.id) {
          // A late 404 for an old session must not drop a newer one.
          if (this.session === session) { this.session = undefined; this.initializing = undefined; }
          throw new SessionExpiredError('Contra MCP HTTP 404: the session ended. The call was not repeated; inspect the account state before retrying a mutation.');
        }
        throw new Error(`Contra MCP HTTP ${response.status}. Inspect the account state before retrying a mutation.`);
      }
      if (message.id === undefined) {
        discard(response.body);
        if (response.status !== 202 && response.status !== 204) throw new Error('MCP notification was not acknowledged.');
        return {};
      }
      const payload = await readRpcResponse(response, message.id, signal);
      // A custom fetch may return after abort, when another handshake already succeeded.
      if (message.method === 'initialize' && !signal.aborted) {
        this.session = { id: response.headers.get('mcp-session-id') ?? undefined, protocolVersion: payload.result?.protocolVersion };
      }
      return { payload };
    });
  }

  async initialize({ retryOn401 = true } = {}) {
    if (!this.initializing) {
      const attempt = (async () => {
        this.session = undefined;
        const result = await this.send('initialize', {
          protocolVersion: SUPPORTED_VERSIONS[0], capabilities: {},
          clientInfo: { name: 'contra-mcp-starter', version: CLIENT_VERSION },
        }, { retryOn401 });
        if (!SUPPORTED_VERSIONS.includes(result?.protocolVersion)) throw new Error('Unsupported MCP protocol version returned by Contra.');
        if (!result.capabilities?.tools) throw new Error('Contra did not advertise MCP tools.');
        await this.send('notifications/initialized', undefined, { notification: true, retryOn401 });
        return result;
      })();
      this.initializing = attempt;
      attempt.catch(() => { if (this.initializing === attempt) { this.initializing = undefined; this.session = undefined; } });
    }
    return this.initializing;
  }

  // Repeats a read once in a new session when the server ended the old one.
  async reading(operation) {
    try { return await operation(); }
    catch (error) {
      if (!(error instanceof SessionExpiredError)) throw error;
      return operation();
    }
  }

  async listTools({ retryOn401 = true } = {}) {
    return this.reading(async () => {
      await this.initialize({ retryOn401 });
      const tools = [];
      const seen = new Set();
      let cursor;
      do {
        const page = await this.send('tools/list', cursor ? { cursor } : {}, { retryOn401 });
        if (!Array.isArray(page?.tools)) throw new Error('Invalid tools/list response.');
        tools.push(...page.tools);
        cursor = page.nextCursor;
        if (cursor !== undefined && cursor !== null && typeof cursor !== 'string') throw new Error('Invalid tools/list cursor.');
        if (cursor && seen.has(cursor)) throw new Error('Repeated tools/list cursor.');
        if (cursor) seen.add(cursor);
        if (seen.size > 100) throw new Error('Too many tools/list pages.');
      } while (cursor);
      return tools;
    });
  }

  // The complete MCP result: every content block, in order. Use it for previews.
  async callToolRaw(name, args = {}, { allowMutation = false, reviewedRead = false, retryOn401 = true } = {}) {
    // An explicit allowlist is intentional: names and annotations alone cannot
    // prove a new tool is read-only. Review the live schema before opting in.
    if (allowMutation === true && reviewedRead === true) throw new Error('Conflicting tool permissions.');
    const read = READ_TOOLS.has(name) || (reviewedRead === true && isReadName(name));
    if (!read && allowMutation !== true) {
      throw new Error('Tool is outside the read-only allowlist. Review its schema and obtain approval before setting allowMutation: true.');
    }
    const call = async () => {
      await this.initialize({ retryOn401 });
      if (!read && retryOn401) await this.renewIfExpiring();
      return this.send('tools/call', { name, arguments: args }, { retryOn401, replay: read });
    };
    const result = await (read ? this.reading(call) : call());
    if (!result || result.isError) {
      const error = new Error(`Contra tool ${name} failed. Response content omitted to protect account data.`);
      // Non-enumerable, so loggers do not serialize it; read it explicitly to see validation errors.
      const toolContent = Array.isArray(result?.content) && result.content.filter((item) => item?.type === 'text' && typeof item.text === 'string').map((item) => item.text).join('\n');
      if (toolContent) Object.defineProperty(error, 'toolContent', { value: toolContent, enumerable: false });
      throw error;
    }
    return result;
  }

  // Convenient form: structured content or the single text block, parsed when it is JSON.
  // With several text blocks it returns the complete result instead of the first block.
  async callTool(name, args = {}, options = {}) { return primaryValue(await this.callToolRaw(name, args, options)); }

  // A mutation is sent once, so renew a nearly expired login before it rather than after a 401.
  async renewIfExpiring() {
    if (this.#accessToken || !this.tokenPath) return;
    const { access_token, refresh_token, expires_at } = readToken(this.tokenPath);
    if (refresh_token && Date.parse(expires_at) < Date.now() + EXPIRY_MARGIN_MS) await this.renewToken(access_token);
  }
}

const defaultClient = new ContraClient();
export function callContraTool(name, args = {}, options = {}) {
  // Preserve the old third-argument retry flag for read calls.
  return defaultClient.callTool(name, args, typeof options === 'boolean' ? { retryOn401: options } : options);
}
export function listTools(options) { return defaultClient.listTools(options); }
export function whoami() { return callContraTool('whoami'); }
export function listServices(username) { return callContraTool('list_services', { username }); }
export function listPortfolioProjects(username, options = {}) {
  return callContraTool('list_portfolio_projects', { username, includeDrafts: options.includeDrafts ?? false, limit: options.limit ?? 10 });
}
