#!/usr/bin/env node
// Generic command line for every tool in the live Contra catalog.
// read / prepare / confirm are separate commands so one call can never do two steps.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ContraClient } from './contra-client.mjs';

const USAGE = `Usage:
  contra tools [FILTER]              list live tool names and descriptions
  contra schema TOOL                 print one tool's live description and input schema
  contra read TOOL [ARGS]            call a tool that Contra marks as read-only
  contra prepare TOOL_prepare [ARGS] create a server-side draft and print its preview
  contra confirm TOOL_confirm ARGS --approved
                                     execute a draft the account owner has approved
  contra auth                        connect the SDK to a Contra account

ARGS is inline JSON or @path/to/file.json.`;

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

function firstLine(text = '') { return text.split('\n').find((line) => line.trim())?.trim() ?? ''; }

// Decides from the live catalog entry, never from a hardcoded tool list.
export function assertAllowed(command, tool, approved) {
  const step = /_(prepare|confirm)$/.exec(tool.name)?.[1] ?? 'other';
  if (command === 'read' && (step !== 'other' || tool.annotations?.readOnlyHint !== true)) {
    throw new UsageError(`${tool.name} is not marked read-only by Contra.`);
  }
  if (command === 'prepare' && step !== 'prepare') throw new UsageError(`${tool.name} is not a prepare tool.`);
  if (command === 'confirm') {
    if (step !== 'confirm') throw new UsageError(`${tool.name} is not a confirm tool.`);
    if (!approved) throw new UsageError('Add --approved only after the account owner approved this exact preview.');
  }
}

export async function run(argv, { client = new ContraClient(), log = console.log } = {}) {
  const approved = argv.includes('--approved');
  const [command, name, rawArgs, ...extra] = argv.filter((item) => item !== '--approved');
  const print = (value) => log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  if (command === 'tools') {
    const filter = name?.toLowerCase();
    const tools = (await client.listTools()).filter((tool) => !filter || `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(filter));
    for (const tool of tools) print(`${tool.name}${tool.annotations?.readOnlyHint === true ? ' [read]' : ''}  ${firstLine(tool.description)}`);
    print(`${tools.length} tool(s)`);
    return;
  }
  if (!['schema', 'read', 'prepare', 'confirm'].includes(command) || !name || extra.length) throw new UsageError(USAGE);
  const args = command === 'schema' ? undefined : parseArgs(rawArgs);
  const tool = (await client.listTools()).find((item) => item.name === name);
  if (!tool) throw new UsageError(`Contra does not offer a tool named ${name}. Run: contra tools`);
  if (command === 'schema') return print({ name: tool.name, description: tool.description, annotations: tool.annotations, inputSchema: tool.inputSchema });
  assertAllowed(command, tool, approved);
  print(await client.callTool(name, args, { allowMutation: true }));
}

export async function main(argv) {
  try {
    if (argv[0] === 'auth') return await (await import('./auth.mjs')).runAuth();
    if (!argv.length || argv[0] === '--help') return console.log(USAGE);
    await run(argv);
  } catch (error) {
    console.error(error.message);
    // Local terminal only: validation text is needed to fix a rejected draft.
    if (error.toolContent) console.error(error.toolContent);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main(process.argv.slice(2));
