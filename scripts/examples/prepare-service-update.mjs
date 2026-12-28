#!/usr/bin/env node
// This creates a real server draft. Use only after reviewing the schema and edits.
import { parseArgs, run, UsageError } from '../cli.mjs';
import { safeText } from '../result.mjs';
import { isMain } from '../runtime.mjs';

export async function prepareServiceUpdate(argv, options) {
  const [flag, slug, input] = argv;
  if (argv.length !== 3 || flag !== '--prepare' || !slug?.trim() || slug.startsWith('-')) {
    throw new UsageError('Usage: node scripts/examples/prepare-service-update.mjs --prepare SERVICE_SLUG @changes.json');
  }
  const changes = parseArgs(input);
  if (Object.hasOwn(changes, 'slug') || !Object.keys(changes).length) {
    throw new UsageError('Provide at least one reviewed change. Supply the service slug only on the command line.');
  }
  await run(['prepare', 'update_productized_service_prepare', JSON.stringify({ slug, ...changes })], options);
}

if (isMain(import.meta.url)) {
  prepareServiceUpdate(process.argv.slice(2)).catch((error) => {
    console.error(safeText(error.message));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
}
