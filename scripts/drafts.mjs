// Remembers which drafts the CLI has shown, so confirm cannot run one it never displayed.
// Stores hashes and expiry times next to the token file, never the preview or the draft ID.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loginKey, readToken, writePrivateJson } from './token-store.mjs';

const LIFETIME_MS = 15 * 60 * 1000; // Contra's documented draft lifetime.

export function draftsPath(tokenPath) { return `${tokenPath}.drafts.json`; }

function collect(value, key, found = new Set()) {
  if (Array.isArray(value)) value.forEach((item) => collect(item, key, found));
  else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      if (name === key) found.add(item);
      else collect(item, key, found);
    }
  }
  return found;
}

// One file per receipt. Deleting a file succeeds in one process only, so two terminals
// cannot both claim a draft, and writing one receipt never restores another.
export function openDrafts(tokenPath, now = Date.now) {
  const dir = draftsPath(tokenPath);
  const login = loginKey(readToken(tokenPath));
  const receipt = (tool, draftId) => path.join(dir, `${crypto.createHash('sha256').update(JSON.stringify([login, tool.replace(/_(prepare|confirm)$/, ''), draftId])).digest('hex')}.json`);
  const expiry = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).expires; } catch { return undefined; }
  };
  const usable = () => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  function prepareFolder() {
    // 1.2.0 candidates kept one JSON file here. Its receipts lived 15 minutes at most.
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isFile()) fs.rmSync(dir, { force: true });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!usable()) throw new Error('Draft receipts need a regular folder.');
    for (const name of fs.readdirSync(dir)) {
      const expires = expiry(path.join(dir, name));
      if (typeof expires === 'number' && expires <= now()) fs.rmSync(path.join(dir, name), { force: true });
    }
  }
  return {
    // Returns the draft's expiry time, or undefined when the preview has no single draft ID.
    record(tool, preview) {
      const ids = [...collect(preview, 'draftId')];
      if (ids.length !== 1 || typeof ids[0] !== 'string' || !ids[0].trim()) return undefined;
      const stated = [...collect(preview, 'expiresAt')].map((date) => typeof date === 'string' ? Date.parse(date) : NaN);
      if (stated.some((date) => !Number.isFinite(date))) return undefined;
      const expires = Math.min(now() + LIFETIME_MS, ...stated);
      if (expires <= now()) return undefined;
      prepareFolder();
      writePrivateJson(receipt(tool, ids[0]), { expires });
      return expires;
    },
    // Single use: an uncertain confirm must be checked on Contra, not repeated.
    claim(tool, draftId) {
      if (!usable()) return false;
      const file = receipt(tool, draftId);
      const expires = expiry(file);
      if (typeof expires !== 'number') return false;
      try { fs.unlinkSync(file); }
      catch (error) {
        if (error.code === 'ENOENT') return false; // Another process claimed it first.
        throw new Error('Cannot use the draft receipt. Nothing was confirmed.');
      }
      return expires > now();
    },
  };
}
