#!/usr/bin/env node
import { whoami } from "../contra-client.mjs";

import { safeText } from '../result.mjs';
const print = (line) => console.log(safeText(line));

try {
  const me = await whoami();
  const profile = me?.visitor?.userAccount?.profile;
  if (!profile?.displayUsername) throw new Error("whoami did not identify the account.");

  print("\n👤 Contra Authenticated Profile\n");
  print(`Username: @${profile?.displayUsername || "unknown"}`);
  print(`Name:     ${profile?.firstName || ""} ${profile?.lastName || ""}`);
  print(`Type:     ${me?.visitor?.selectedUserType || "N/A"}`);
  print(`Profile:  https://contra.com/${profile?.displayUsername}\n`);
} catch (err) {
  console.error("❌ Failed to query profile:", safeText(err.message));
  process.exit(1);
}
