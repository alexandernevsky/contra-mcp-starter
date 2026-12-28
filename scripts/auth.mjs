#!/usr/bin/env node
import http from 'node:http';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { assertWritable, defaultTokenPath, readToken, writeToken } from './token-store.mjs';
import { fetchJson } from './http.mjs';
import { ContraClient } from './contra-client.mjs';
import { draftsPath } from './drafts.mjs';
import { ISSUER, isTrustedEndpoint, MCP_URL, METADATA_URL, RESOURCE_METADATA_URL, TOKEN_URL, tokenFields } from './oauth.mjs';
import { safeText } from './result.mjs';
import { isMain } from './runtime.mjs';

export { METADATA_URL };

export async function discoverOAuth(fetchImpl = fetch) {
  const resource = await fetchJson(fetchImpl, RESOURCE_METADATA_URL, {}, 30000, 'OAuth discovery');
  if (resource?.resource !== MCP_URL || !Array.isArray(resource.authorization_servers) ||
      !resource.authorization_servers.includes(ISSUER)) throw new Error('Unexpected Contra resource or authorization server.');
  const metadata = await fetchJson(fetchImpl, METADATA_URL, {}, 30000, 'OAuth discovery');
  if (metadata?.issuer !== ISSUER) throw new Error('OAuth metadata names an unexpected issuer.');
  for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) {
    if (!metadata[key]) throw new Error(`Missing OAuth ${key}.`);
    if (!isTrustedEndpoint(metadata[key])) throw new Error('OAuth endpoint must use the trusted https://contra.com origin.');
  }
  if (metadata.token_endpoint !== TOKEN_URL) throw new Error('Contra token endpoint changed. Verify it before connecting.');
  if (!Array.isArray(metadata.code_challenge_methods_supported) || !metadata.code_challenge_methods_supported.includes('S256')) throw new Error('Contra must support PKCE S256.');
  if (!Array.isArray(metadata.token_endpoint_auth_methods_supported) || !metadata.token_endpoint_auth_methods_supported.includes('none')) throw new Error('Public OAuth clients are not supported.');
  return metadata;
}

export function createPkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

function stateMatches(actual, expected) {
  if (!actual) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Checked before the code is exchanged. RFC 9207: a present issuer must match even
// when the server does not advertise the parameter; an advertised one must be present.
export function assertIssuer(issuers, metadata) {
  if (!issuers.length && !metadata.authorization_response_iss_parameter_supported) return;
  if (issuers.length !== 1 || issuers[0] !== metadata.issuer) throw new Error('OAuth issuer mismatch. No code was exchanged.');
}

export async function listenForCallback({ state, onCode, port = 4567, timeoutMs = 300000 }) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535.');
  let resolve, reject, timer, consumed = false;
  const received = new Promise((yes, no) => { resolve = yes; reject = no; });
  received.catch(() => {}); // Caller may still be performing discovery/registration.
  let redirectUri;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    // Resolves once the page is delivered, so closing the server cannot cut it off.
    const reply = (status, text) => res.destroyed ? Promise.resolve() : new Promise((sent) => { res.on('close', sent); res.writeHead(status); res.end(text, sent); });
    if (req.headers.host !== new URL(redirectUri).host) return reply(400, 'Invalid callback host.');
    if (req.method !== 'GET') return reply(405, 'Use GET.');
    let url;
    try { url = new URL(req.url, redirectUri); } catch { return reply(400, 'Invalid callback URL.'); }
    if (url.origin !== new URL(redirectUri).origin || url.pathname !== '/callback') return reply(404, 'Not found.');
    if (consumed) return reply(409, 'Callback already handled.');
    if (url.searchParams.getAll('state').length !== 1 || !stateMatches(url.searchParams.get('state'), state)) {
      return reply(400, 'Invalid OAuth state.');
    }
    if (url.searchParams.has('error')) {
      consumed = true; clearTimeout(timer);
      await reply(400, 'Contra authorization was declined or failed.');
      reject(new Error('Contra authorization was declined or failed.'));
      server.close();
      return;
    }
    if (url.searchParams.getAll('code').length !== 1 || !url.searchParams.get('code')) return reply(400, 'Missing authorization code.');
    consumed = true; clearTimeout(timer);
    try {
      const result = await onCode(url.searchParams.get('code'), url.searchParams.getAll('iss'));
      await reply(200, 'Contra connection verified. You can close this tab.');
      resolve(result);
    } catch (error) {
      await reply(500, 'Contra connection failed. Check the terminal; no success was recorded.');
      reject(error);
    } finally { server.close(); }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  await new Promise((yes, no) => { server.once('error', no); server.listen(port, '127.0.0.1', yes); });
  redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  timer = setTimeout(() => {
    consumed = true;
    reject(new Error('OAuth callback timed out. Run npm run auth to try again.'));
    server.close(); server.closeAllConnections();
  }, timeoutMs);
  return {
    redirectUri, received,
    close() { clearTimeout(timer); consumed = true; server.close(); server.closeAllConnections(); reject(new Error('OAuth callback closed.')); },
  };
}

// Resolves to false when no browser could be started. Never keeps this process alive.
export async function openBrowser(url) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
    child.unref();
  });
}

function savedLogin(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
  const bytes = fs.readFileSync(file, 'utf8');
  try { return { bytes, username: readToken(file).username }; }
  catch { return { bytes, damaged: true }; }
}

export async function runAuth({ fetchImpl = fetch, authorize = openBrowser, tokenPath = defaultTokenPath(), port = Number(process.env.PORT ?? 4567), expectedUsername, log = console.log } = {}) {
  if (expectedUsername !== undefined && (typeof expectedUsername !== 'string' || !expectedUsername.trim())) throw new Error('Invalid expected username.');
  tokenPath = path.resolve(tokenPath);
  assertWritable(tokenPath);
  const original = savedLogin(tokenPath);
  // The owner of a damaged file is unknown, so the replacement account must be named.
  if (original?.damaged && !expectedUsername) {
    throw new Error(`The token file ${tokenPath} is damaged. To replace it, run: contra auth --expect=USERNAME. It stays unchanged until that account is verified.`);
  }
  const pkce = createPkce();
  const state = crypto.randomBytes(32).toString('base64url');
  let metadata, clientId, username;
  const callback = await listenForCallback({ state, port, onCode: async (code, issuers) => {
    if (!metadata || !clientId) throw new Error('OAuth flow is not ready.');
    assertIssuer(issuers, metadata);
    const response = await fetchJson(fetchImpl, metadata.token_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: callback.redirectUri, code_verifier: pkce.verifier, resource: MCP_URL }).toString(),
    }, 30000, 'Token exchange');
    const fields = tokenFields(response, 'Token exchange');
    // Verify in memory. Until this succeeds an earlier login stays untouched.
    const me = await new ContraClient({ accessToken: fields.access_token, fetchImpl }).callTool('whoami');
    username = me?.visitor?.userAccount?.profile?.displayUsername;
    if (typeof username !== 'string' || !username.trim() || safeText(username) !== username || /\s/.test(username)) throw new Error('whoami identity could not be verified. Nothing was saved.');
    if (!isDeepStrictEqual(savedLogin(tokenPath), original)) throw new Error('Login changed during authorization. Nothing was saved.');
    const expected = expectedUsername ?? original?.username;
    if (expected && expected !== username) {
      throw new Error(`Signed in as @${username}, but this token file is for @${expected}. Nothing was saved. Use --expect=${username} to switch, or another CONTRA_TOKEN_PATH.`);
    }
    // No global editor config is read or changed. The SDK owns only this file.
    // Fail before committing a login if the old approvals cannot be cleared.
    fs.rmSync(draftsPath(tokenPath), { recursive: true, force: true });
    writeToken(tokenPath, { ...fields, client_id: clientId, token_endpoint: metadata.token_endpoint, resource: MCP_URL, username, created_at: new Date().toISOString() });
    return { verified: true };
  } });
  try {
    metadata = await discoverOAuth(fetchImpl);
    const registration = await fetchJson(fetchImpl, metadata.registration_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Contra MCP Starter Toolkit', redirect_uris: [callback.redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'mcp:tools' }),
    }, 30000, 'OAuth registration');
    if (typeof registration.client_id !== 'string' || !registration.client_id) throw new Error('OAuth registration returned no client ID.');
    clientId = registration.client_id;
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: callback.redirectUri, scope: 'mcp:tools', code_challenge: pkce.challenge, code_challenge_method: 'S256', state, resource: MCP_URL }).toString();
    log('Authorize Contra in your browser. Waiting for the local callback.');
    // Some launchers exit only when the browser does, so do not wait for them.
    const opening = Promise.resolve(authorize(url.href)).then((opened) => {
      if (!opened) log(`Open this authorization URL locally: ${url.href}`);
      return callback.received;
    });
    await Promise.race([callback.received, opening]);
    log(`Contra identity verified as @${username}. SDK token saved to ${tokenPath} with owner-only POSIX permissions.`);
    return { verified: true };
  } finally { callback.close(); }
}

if (isMain(import.meta.url)) {
  // The CLI owns flag parsing, so npm run auth honours --expect and --help too.
  // No top-level await: the CLI imports this module and would wait for it forever.
  import('./cli.mjs').then(({ main }) => main(['auth', ...process.argv.slice(2)]));
}
