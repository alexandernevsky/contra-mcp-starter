#!/usr/bin/env node
import { whoami, listPortfolioProjects } from '../contra-client.mjs';
import { isMain } from '../runtime.mjs';
import { safeText } from '../result.mjs';

export async function inspectProjects(argv, { identify = whoami, list = listPortfolioProjects, log = console.log } = {}) {
  if (argv.length > 1 || (argv.length && argv[0] !== '--include-drafts')) {
    throw new Error('Usage: npm run projects -- [--include-drafts]');
  }
  const includeDrafts = argv.includes('--include-drafts');
  const username = (await identify())?.visitor?.userAccount?.profile?.displayUsername;
  if (!username) throw new Error('Could not detect authenticated username from Contra token.');
  const print = (line) => log(safeText(line));
  const limit = 25;
  const data = await list(username, { includeDrafts, limit });
  if (!Array.isArray(data?.projects)) throw new Error('Unexpected portfolio response.');
  const visible = (item) => includeDrafts || !item.isDraft;
  const projects = data.projects.filter(visible);
  const workPosts = (data.workPosts ?? []).filter(visible);
  print(`@${username} · ${includeDrafts ? 'including drafts' : 'published only'} · request limit ${limit}`);
  print(`Returned ${projects.length} case studies and ${workPosts.length} work posts.`);
  for (const p of projects) {
    print(`[${p.isDraft ? 'DRAFT' : 'LIVE'}] ${p.title} · ${p.slug} · ${p.publishedAt || 'Not published'}`);
    print(`Tools: ${p.tools?.map((tool) => typeof tool === 'string' ? tool : tool.name).join(', ') || 'None'}`);
  }
  for (const w of workPosts) print(`Work post: ${w.title} · ${w.slug} · ${w.socialPost?.url || 'N/A'}`);
}

if (isMain(import.meta.url)) {
  inspectProjects(process.argv.slice(2)).catch((error) => { console.error(safeText(error.message)); process.exitCode = 1; });
}
