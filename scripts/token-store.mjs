import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCAL_TOKEN_PATH = path.join(ROOT_DIR, 'contra_token.json');

const legacyPath = () => path.join(os.homedir(), '.gemini/config/contra_token.json');

// An installed copy must not keep credentials in node_modules: a reinstall deletes them.
export function userTokenPath(env = process.env) {
  const base = process.platform === 'win32'
    ? env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.resolve(base, 'contra-mcp-starter', 'contra_token.json');
}

export function isInstalled(root = ROOT_DIR) { return root.split(path.sep).includes('node_modules'); }

// Where a new login is saved.
export function defaultTokenPath() {
  if (process.env.CONTRA_TOKEN_PATH) return path.resolve(process.env.CONTRA_TOKEN_PATH);
  return isInstalled() ? userTokenPath() : LOCAL_TOKEN_PATH;
}

// Where an existing login is read from.
export function resolveTokenPath() {
  if (process.env.CONTRA_TOKEN_PATH) return path.resolve(process.env.CONTRA_TOKEN_PATH);
  const candidates = isInstalled() ? [userTokenPath(), LOCAL_TOKEN_PATH, legacyPath()] : [LOCAL_TOKEN_PATH, legacyPath()];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found) return found;
  throw new Error('Contra token not found. Run the auth command for the SDK, or connect your AI client directly with OAuth.');
}

// A refresh changes bearer credentials, but never the login that owns a session.
export function loginKey(data) {
  const identity = JSON.stringify([data.client_id, data.username, data.created_at, data.resource,
    data.client_id ? null : data.access_token]);
  return crypto.createHash('sha256').update(identity).digest('hex');
}

export function readToken(tokenPath) {
  if (!fs.lstatSync(tokenPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Cannot read Contra token file. Expected a regular file.');
  }
  let data;
  try { data = JSON.parse(fs.readFileSync(tokenPath, 'utf8')); }
  catch { throw new Error('Cannot read Contra token file. Reconnect or check CONTRA_TOKEN_PATH.'); }
  if (typeof data?.access_token !== 'string' || !data.access_token.trim()) throw new Error('Contra token file has no access token.');
  return data;
}

// Call before any request that rotates credentials: a rotated token that cannot be saved is lost.
export function assertWritable(tokenPath) {
  const target = path.resolve(tokenPath);
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('Token destination must be a regular file.');
  // Only the folder is created here, with owner-only access when it is new.
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.accessSync(path.dirname(target), fs.constants.W_OK);
  } catch { throw new Error('Token folder is not writable.'); }
}

export function writePrivateJson(file, data) {
  assertWritable(file);
  const target = path.resolve(file);
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export const writeToken = writePrivateJson;
