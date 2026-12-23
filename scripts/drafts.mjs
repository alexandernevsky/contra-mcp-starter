// Remembers which drafts the CLI has shown, so confirm cannot run one it never displayed.
// Stores hashes and expiry times next to the token file, never the preview or the draft ID.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { writePrivateJson } from './token-store.mjs';

const LIFETIME_MS = 15 * 60 * 1000; // Contra's documented draft lifetime.

export function draftsPath(tokenPath) { return `${tokenPath}.drafts.json`; }

function collect(value, key, found = new Set()) {
  if (Array.isArray(value)) value.forEach((item) => collect(item, key, found));
  else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      if (name === key && typeof item === 'string' && item) found.add(item);
      else collect(item, key, found);
    }
  }
  return found;
}

export function openDrafts(tokenPath, now = Date.now) {
  const file = draftsPath(tokenPath);
  const load = () => {
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
    return Object.fromEntries(Object.entries(data ?? {}).filter(([, expires]) => typeof expires === 'number' && expires > now()));
  };
  const key = (tool, draftId) => crypto.createHash('sha256').update(`${tool.replace(/_(prepare|confirm)$/, '')}\n${draftId}`).digest('hex');
  return {
    // Returns the draft's expiry time, or undefined when the preview has no single draft ID.
    record(tool, preview) {
      const ids = [...collect(preview, 'draftId')];
      if (ids.length !== 1) return undefined;
      const stated = [...collect(preview, 'expiresAt')].map(Date.parse).filter(Number.isFinite);
      const expires = Math.min(now() + LIFETIME_MS, ...stated);
      if (expires <= now()) return undefined;
      writePrivateJson(file, { ...load(), [key(tool, ids[0])]: expires });
      return expires;
    },
    // Single use: an uncertain confirm must be checked on Contra, not repeated.
    claim(tool, draftId) {
      const { [key(tool, draftId)]: expires, ...rest } = load();
      if (!expires) return false;
      writePrivateJson(file, rest);
      return true;
    },
  };
}
