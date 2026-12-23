// Repository-only path check. Never read or print the contents of account exports.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' },
});
const allowed = new Set([
  ...JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).files,
  'README.md', 'LICENSE', 'package.json', '.gitignore',
  '.githooks/pre-push', 'checks/privacy.mjs', 'checks/release.mjs',
]);
const privatePath = /(^|\/)(\.private|exports|\.contra|\.gemini|\.cursor|\.env(?:\..*)?|.*(?:token|\.drafts)\.json(?:\..*)?|.*\.(?:tmp|log))($|\/)/i;

function check(entries) {
  for (const entry of entries.split('\0')) {
    if (!entry) continue;
    const match = /^(100644|100755) [^\t]+\t(.+)$/u.exec(entry);
    if (!match || !allowed.has(match[2]) || privatePath.test(match[2])) {
      throw new Error('Unapproved path or file type in index or history.');
    }
  }
}

function pushedTips() {
  const tips = [];
  for (const line of readFileSync(0, 'utf8').split('\n').filter(Boolean)) {
    const [, oid] = line.split(' ');
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) throw new Error();
    if (!/^0+$/.test(oid)) tips.push(oid + '^{commit}');
  }
  return tips;
}

try {
  const hook = process.argv[2] === '--pre-push';
  const tips = hook ? pushedTips() : ['HEAD'];
  if (!hook) check(git('ls-files', '--stage', '-z'));
  if (tips.length) {
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') throw new Error();
    // Inspect all reachable trees, including files removed before the branch tip.
    const trees = git('log', '--format=%T', ...tips, '--').trim().split('\n');
    for (const tree of new Set(trees)) check(git('ls-tree', '--full-tree', '-r', '-z', tree));
  }
  if (!hook) console.log('Checked the index and all trees reachable from HEAD.');
} catch {
  console.error('Privacy check failed. Review tracked paths, file types and full history locally. Private filenames omitted.');
  process.exitCode = 1;
}
