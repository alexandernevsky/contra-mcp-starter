import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// True when the module is the program being run, also through a symlinked bin or folder.
export function isMain(moduleUrl) {
  if (!process.argv[1]) return false;
  try { return moduleUrl === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; }
}
