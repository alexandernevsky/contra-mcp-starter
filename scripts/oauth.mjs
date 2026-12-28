// Pinned OAuth facts for Contra, shared by login and refresh.
export const MCP_URL = 'https://contra.com/mcp'; // Also the RFC 8707 resource identifier.
export const RESOURCE_METADATA_URL = 'https://contra.com/.well-known/oauth-protected-resource/mcp';
export const ISSUER = 'https://contra.com/api';
export const TOKEN_URL = 'https://contra.com/api/mcp/oauth/token';
export const METADATA_URL = 'https://contra.com/.well-known/oauth-authorization-server/api';

export function isTrustedEndpoint(value) {
  if (typeof value !== 'string') return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === 'https:' && url.origin === 'https://contra.com' && !url.username && !url.password && !url.hash;
}

// Validates a token response and returns only the fields worth storing.
export function tokenFields(data, label) {
  if (typeof data?.access_token !== 'string' || !data.access_token.trim()) throw new Error(`${label} returned no access token.`);
  if (data.token_type !== undefined && String(data.token_type).toLowerCase() !== 'bearer') throw new Error('Unsupported OAuth token type.');
  const fields = { access_token: data.access_token };
  if (typeof data.refresh_token === 'string' && data.refresh_token) fields.refresh_token = data.refresh_token;
  const expiry = new Date(Number.isFinite(data.expires_in) ? Date.now() + data.expires_in * 1000 : NaN);
  if (Number.isFinite(data.expires_in) && data.expires_in > 0 && Number.isFinite(expiry.getTime())) {
    fields.expires_in = data.expires_in;
    fields.expires_at = expiry.toISOString();
  }
  return fields;
}
