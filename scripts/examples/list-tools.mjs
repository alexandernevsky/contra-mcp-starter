#!/usr/bin/env node
import { listTools } from '../contra-client.mjs';
import { safeText } from '../result.mjs';
const print = (line) => console.log(safeText(line));

try {
  const tools = await listTools();
  // Schemas describe the API; no account content or tokens are printed.
  print(JSON.stringify({ count: tools.length, tools }, null, 2));
} catch (error) { console.error(safeText(error.message)); process.exitCode = 1; }
