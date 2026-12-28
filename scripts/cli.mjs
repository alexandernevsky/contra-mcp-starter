#!/usr/bin/env node
// Command line for the live Contra catalog.
// read / prepare / confirm are separate commands so one call can never do two steps.
import fs from 'node:fs';
import { ContraClient } from './contra-client.mjs';
import { openDrafts } from './drafts.mjs';
import { toolKind } from './policy.mjs';
import { completeValue, primaryValue, safeText } from './result.mjs';
import { isMain } from './runtime.mjs';
import { resolveTokenPath } from './token-store.mjs';

const USAGE = `Usage:
  contra tools [FILTER]              list live tool names and descriptions
  contra schema TOOL                 print one tool's live description and input schema
  contra read TOOL [ARGS] [--full]   call a read-only tool; --full prints every returned block
  contra prepare TOOL_prepare ARGS   create a server-side draft and print its complete preview
  contra confirm TOOL_confirm ARGS --approved
                                     execute a draft the account owner has approved
  contra auth [--expect=USERNAME]    connect the SDK to a Contra account

ARGS is inline JSON or @path/to/file.json.
confirm accepts only a draft that this command line prepared and displayed, once.
Add --show-error to print Contra's own error text, which may contain account data.`;

const FLAGS = {
  tools: ['--show-error'], schema: ['--show-error'], read: ['--full', '--show-error'], prepare: ['--show-error'], confirm: ['--approved', '--show-error'], auth: ['--expect'],
};
const POSITIONALS = { tools: [0, 1], schema: [1, 1], read: [1, 2], prepare: [2, 2], confirm: [2, 2], auth: [0, 0] };
const MAX_ERROR_TEXT = 4000;

export class UsageError extends Error {}

export function parseArgs(value) {
  if (value === undefined) return {};
  let source = value;
  if (value.startsWith('@')) {
    try { source = fs.readFileSync(value.slice(1), 'utf8'); }
    catch { throw new UsageError(`Cannot read arguments file: ${value.slice(1)}`); }
  }
  let parsed;
  try { parsed = JSON.parse(source); } catch { throw new UsageError('ARGS must be valid JSON or @file.json.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new UsageError('ARGS must be a JSON object.');
  return parsed;
}

export function parseCommand(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, command)) throw new UsageError(USAGE);
  const flags = {}, positionals = [];
  for (const item of rest) {
    if (!item.startsWith('--')) { positionals.push(item); continue; }
    const [flag, ...value] = item.split('=');
    if (!FLAGS[command].includes(flag)) throw new UsageError(`${flag} does not apply to contra ${command}.`);
    if (Object.hasOwn(flags, flag.slice(2))) throw new UsageError('Duplicate option.');
    if (flag === '--expect' ? !value.join('=').trim() : value.length !== 0) throw new UsageError(USAGE);
    flags[flag.slice(2)] = value.length ? value.join('=') : true;
  }
  const [least, most] = POSITIONALS[command];
  if (positionals.length < least || positionals.length > most) throw new UsageError(USAGE);
  return { command, flags, name: positionals[0], rawArgs: positionals[1] };
}

function firstLine(text = '') { return text.split('\n').find((line) => line.trim())?.trim() ?? ''; }

function assertKind(command, tool) {
  if (toolKind(tool) !== command) {
    throw new UsageError(command === 'read' ? `${tool.name} is not a recognized read-only tool.` : `${tool.name} is not a ${command} tool.`);
  }
}

// Catches omissions before anything is sent. Contra still validates the rest.
function assertRequired(tool, args) {
  const missing = (tool.inputSchema?.required ?? []).filter((key) => !Object.hasOwn(args, key));
  if (missing.length) throw new UsageError(`Missing required fields: ${missing.join(', ')}. Run: contra schema ${tool.name}`);
}

export async function run(argv, { client = new ContraClient(), drafts, log = console.log, warn = console.error } = {}) {
  const { command, flags, name, rawArgs } = parseCommand(argv);
  const print = (value) => log(safeText(typeof value === 'string' ? value : JSON.stringify(value, null, 2)));
  if (command === 'tools') {
    const filter = name?.toLowerCase();
    const tools = (await client.listTools()).filter((tool) => !filter || `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(filter));
    for (const tool of tools) {
      const kind = toolKind(tool);
      print(`${tool.name}${kind === 'other' ? '' : ` [${kind}]`}  ${firstLine(tool.description)}`);
    }
    print(`${tools.length} tool(s)`);
    return;
  }

  // Reject everything that can be judged locally before contacting Contra.
  const args = parseArgs(rawArgs);
  if (command === 'confirm') {
    if (flags.approved !== true) throw new UsageError('Add --approved only after the account owner approved this exact preview.');
    if (Object.hasOwn(args, 'confirm') && args.confirm !== true) throw new UsageError('confirm must be true when supplied.');
    if (typeof args.draftId !== 'string' || !args.draftId.trim()) throw new UsageError('confirm needs the draftId from the approved preview.');
  }
  const matches = (await client.listTools()).filter((item) => item.name === name);
  if (!matches.length) throw new UsageError(`Contra does not offer a tool named ${name}. Run: contra tools`);
  if (matches.length > 1) throw new Error(`Contra listed ${name} more than once. Refusing to choose.`);
  const [tool] = matches;
  if (command === 'schema') return print({ name: tool.name, description: tool.description, annotations: tool.annotations, inputSchema: tool.inputSchema });
  assertKind(command, tool);
  assertRequired(tool, args);

  if (command === 'prepare' && name === 'update_productized_service_prepare' && !Object.keys(args).some((key) => key !== 'slug')) {
    throw new UsageError('Include the service changes as well as the slug.');
  }
  if (command === 'read') {
    const result = await client.callToolRaw(name, args, { reviewedRead: true });
    const full = completeValue(result);
    const main = primaryValue(result);
    // primaryValue returns the raw result when it cannot pick one value.
    const useFull = flags.full || main === result;
    print(useFull ? full.value : main);
    if (useFull && !full.complete) warn('Some returned blocks cannot be shown in a terminal.');
    if (!useFull && full.value?.content && full.value.content !== main?.content) warn('Contra returned more blocks. Add --full to print all of them.');
    return;
  }

  const store = drafts ?? openDrafts(client.tokenPath ?? resolveTokenPath());
  if (command === 'prepare') {
    const { value, complete } = completeValue(await client.callToolRaw(name, args, { allowMutation: true }));
    print(value);
    if (!complete) return warn('This preview is incomplete: some blocks cannot be shown here. It cannot be confirmed from this command line.');
    const expires = store.record(name, value);
    warn(expires ? `Show the owner this complete preview. It can be confirmed once, until ${new Date(expires).toISOString()}.`
      : 'No single current draft ID was found, so this preview cannot be confirmed from this command line.');
    return;
  }
  if (!store.claim(name, args.draftId)) {
    throw new UsageError('This draft was not prepared here, has expired or was already used. Prepare it again and get approval for the new preview.');
  }
  const { value } = completeValue(await client.callToolRaw(name, args, { allowMutation: true }));
  print(value);
}

export async function main(argv) {
  try {
    if (!argv.length || argv.some((item) => ['--help', '-h'].includes(item)) || argv[0] === 'help') return console.log(USAGE);
    if (argv[0] === 'auth') {
      const { flags } = parseCommand(argv);
      return await (await import('./auth.mjs')).runAuth({ expectedUsername: flags.expect });
    }
    await run(argv);
  } catch (error) {
    console.error(safeText(error.message));
    if (error.toolContent) {
      // Contra's text can quote account data, and stderr often ends up in logs.
      console.error(argv.includes('--show-error') ? safeText(error.toolContent.slice(0, MAX_ERROR_TEXT))
        : 'Check the arguments against contra schema, or add --show-error to print Contra\'s error text.');
    }
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}

if (isMain(import.meta.url)) await main(process.argv.slice(2));
