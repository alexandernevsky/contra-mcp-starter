# Verification

## 2026-12-28 · 1.2.0 on `main`

- `npm test`: 57 passed on Node 22 and Node 24, Linux. `npm run check:privacy` passed. `npm run verify:release`: 2 passed.
- Case studies were created, updated and published through Contra's official connector in an AI client, with the owner's approval. The media notes in the README come from that work.
- That work did not use this toolkit's own login or commands. A live `prepare` and `confirm` through this CLI, macOS and Windows with the final 1.2.0 code, and Node 18.20 remain unverified.

---

## 2026-12-23 · 1.2.0 candidate based on `222a2f5`

Local macOS results for the separate review branch. The original checkpoint passed 30 offline tests on Node 22.23.4.

| Check | Node 22.23.4 / npm 10.9.9 | Node 24.14.1 / npm 11.11.0 |
| --- | --- | --- |
| `npm test` | 50 passed | 50 passed |
| `npm run verify:release` | 2 passed | 2 passed |

- Synthetic OAuth and loopback tests exercise issuer and resource validation, old login preservation, failed identity checks, refresh rotation, switching accounts and the absence of write replay. The transport tests cover session renewal, pagination restart, late handshakes, stalled or failed streams and mixed JSON/SSE.
- Independent review of authentication and transport identified late session replacement, leaked stream error text, overly permissive read names, missing in-memory credentials falling back to disk and credentials visible in serialized clients. Regression tests cover these cases.
- CLI tests cover annotations, malformed arguments, multiple preview blocks, hidden media, expired and mismatched receipts, uncertain confirmation outcomes, terminal controls and opt-in error details. The examples use simulated accounts.
- The offline release check packs 37 public files from an isolated copy seeded with dummy private files, installs the tarball in a temporary consumer, and exercises exports, token paths, `npm run contra -- --help` and `npm run contra -- read whoami` with a stub. It also pushes clean and rejected refs to a temporary local bare Git repository. A forced private file deleted in a later commit still blocks the push.
- `npm run check:privacy` checks filenames and file modes in the index and history of HEAD. The optional `.githooks/pre-push` examines the trees reachable from proposed tips. Each commit is checked against the file list in its own `package.json`. History up to `1f4fb2b` and `222a2f5` predates or was reviewed with that list and is skipped. Both require full history. Neither scans the contents of approved files or commit messages. Review those separately. The hook is enabled only inside the test fixture during verification.

No real user token, login, refresh, account read, draft, confirmation or publication was used to test this candidate. No GitHub Actions or external push was needed. A real Contra session, native editor sign-in, Windows and Node 18.20 remain unverified. The client still negotiates the three protocol versions listed in the README. Newer protocol support requires separate compatibility work. Use only one process per token file.

---

## Historical report · 2026-10-27

Scope: the 1.1.0 working tree based on commit `453f3fb19b796421f82104444c5f06c328b8ccad`. This is a local implementation report, not a published GitHub release receipt.

### Local checks

- `npm test`: **24 tests passed**, zero failures or skipped tests, using the existing Node **22.23.2** installation. No package installation or hosted CI run.
- Coverage includes PKCE/state, loopback callback binding, duplicate callbacks, host/path/method rejection, denial/error handling, callback expiry, full synthetic OAuth flow, secure token replacement, JSON/SSE parsing, CR/LF/CRLF and UTF-8 chunk boundaries, open streams, request IDs, initialization/session headers, tools pagination, refresh rotation/coalescing, disabled retry propagation, failures/timeouts and default mutation guards.
- A real loopback HTTP server verifies initialization → refresh → catalog → account reads with mixed JSON and SSE. All its credentials and account data are synthetic.
- An auth CLI subprocess test verifies a nonzero exit on discovery failure without opening a browser or writing a token.
- Static validation passed for all 13 JavaScript modules, 30 relative Markdown links, the JSON/TOML configuration examples and Git diff whitespace.
- Independent review found two issues (CR-only SSE at EOF and disabled refresh not reaching initialization); both were corrected and covered by regression tests. Follow-up review found no additional material auth/correctness issue.
- Codex `mcp add --help` and `mcp login --help` confirmed documented syntax. A read-only `codex mcp get` with temporary `-c` overrides accepted the example's streamable HTTP URL and three-tool allowlist. No Codex configuration was installed or changed.

The shell's default Node resolution once reached an unrelated broken Homebrew dynamic-library dependency. Validation used the already-installed `/opt/homebrew/opt/node@22/bin/node`; no runtime was upgraded or repaired. Node 18.20 and Windows were not exercised.

### Live Contra checks

The owner explicitly authorized a new SDK OAuth login and subsequent read-only checks. A previous saved session returned 401 and its refresh returned 400; that failure was not reported as a pass and was not repeatedly retried.

The updated SDK then completed:

- OAuth discovery, dynamic client registration, PKCE browser callback, token exchange and `whoami` verification.
- A separate real refresh-token exchange followed by identity verification for the intended account.
- MCP initialization with negotiated protocol **2025-03-26**, initialized notification and `tools/list` discovery.
- `npm run health`'s equivalent script: **123 tools**, identity verified, **3 services** and **5 published projects** returned (portfolio request limit 10).
- The `whoami`, `services` and `projects` npm commands exited successfully with populated output. Private response bodies and tokens are not included here.

The tool count is an account-specific observation, not a fixed API guarantee. The live schemas still expose profile, productized-service and portfolio prepare/confirm tools. Schema discovery does not prove that a mutation succeeds.

**No Contra content mutation, prepare, confirm, publication, message, invoice or payment was performed.** OAuth registration/consent and token renewal were the authorized account-access changes. The new SDK credential file is ignored by Git; it is not part of the deliverable.

### Limits

- No live write was tested, in accordance with the owner's hold. No server draft was created.
- Native Codex, Claude, Cursor, Windsurf and Antigravity sign-ins were not executed. Their documentation/configuration was checked separately from the working SDK login.
- This does not certify all 123 tools, media uploads, every account role or every supported protocol version.
- No cross-process refresh lock exists. Use one process per SDK token file.
- No GitHub push, Actions dispatch or release was performed during these checks.

### Sources

- [Contra MCP capabilities and installation](https://contra.com/features/mcp)
- [Contra OAuth metadata](https://contra.com/.well-known/oauth-authorization-server)
- [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp)
- [Codex CLI commands](https://learn.chatgpt.com/docs/developer-commands)
- [Claude Code MCP](https://code.claude.com/docs/en/mcp)
- [Cursor MCP](https://cursor.com/docs/mcp)
- [MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports)
