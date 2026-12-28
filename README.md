# Contra MCP Starter Toolkit

A zero-dependency Node.js client, OAuth helper and content templates for working with [Contra's official remote MCP](https://contra.com/features/mcp).

[English](README.md) · [Русский](README.ru.md)

**For Codex and other OAuth-capable AI clients, connect directly to `https://contra.com/mcp`.** This repository is useful for JavaScript scripts, repeatable content workflows and local tests. It is a client library, **not a stdio MCP server**.

## How it fits together

```mermaid
flowchart LR
  you[You] --> client[AI client<br/>Codex, Claude, Cursor]
  you --> cli[This toolkit<br/>CLI and JavaScript SDK]
  client -->|OAuth| mcp[contra.com/mcp]
  cli -->|OAuth| mcp
  mcp --> prepare[prepare<br/>server draft, 15 minutes]
  prepare --> review{You approve<br/>the preview}
  review -->|yes| confirm[confirm]
  review -->|no| prepare
  confirm --> profile[Contra profile]
```

| Path | What is inside |
| --- | --- |
| `scripts/` | The client, OAuth, the `contra` command and small examples |
| `templates/` | Example copy for a profile, services and a case study |
| `tests/`, `checks/` | Offline tests, the privacy check and the release check |
| `docs/VERIFICATION.md` | What was tested, when, and what was not |
| `AGENTS.md`, `PROMPTS.md` | Rules and prompts for an AI agent |

## Connect Codex

Use a current Codex installation with remote MCP and OAuth support:

```bash
codex mcp add contra --url https://contra.com/mcp
```

Complete the browser authorization if prompted. Otherwise start it explicitly:

```bash
codex mcp login contra
codex mcp list
```

Codex manages its own OAuth credentials and renewal. You do not need `npm run auth`, a copied Bearer token or this repository's token file for this route.

Alternatively add the following to `~/.codex/config.toml` (or a trusted project's `.codex/config.toml`), then run `codex mcp login contra`:

```toml
[mcp_servers.contra]
url = "https://contra.com/mcp"
# Start with the three read operations used by this toolkit.
enabled_tools = ["whoami", "list_services", "list_portfolio_projects"]
```

[Example config](.agents/codex.config.example.toml). Reload the client/session if the new tools do not appear. The allowlist intentionally excludes writes; broaden it only for a reviewed task and after checking the current tool schemas. Host tool approvals and the Contra prepare/confirm workflow still apply.

First prompt:

> Read AGENTS.md. Use Contra only to verify my identity and inspect my services and published portfolio. Do not prepare drafts, confirm changes, send messages or perform financial operations. Report missing access rather than changing account settings.

See the [official Codex MCP guide](https://learn.chatgpt.com/docs/extend/mcp) and [CLI reference](https://learn.chatgpt.com/docs/developer-commands). Commands were also checked against the locally installed CLI on 2026-10-27; the SDK OAuth flow was subsequently verified live. Native Codex sign-in was not run.

## Other AI clients

- **Claude Code:** `claude mcp add --transport http contra https://contra.com/mcp`, then authenticate through `/mcp`. See [Claude's guide](https://code.claude.com/docs/en/mcp).
- **Claude Desktop / web:** use the remote connector UI with `https://contra.com/mcp` where your plan/admin policy allows custom connectors. Do not launch `scripts/contra-client.mjs` as a server.
- **Cursor:** configure a remote URL in `.cursor/mcp.json`, then complete OAuth in Cursor. See [Cursor's MCP guide](https://cursor.com/docs/mcp).

```json
{
  "mcpServers": {
    "contra": { "url": "https://contra.com/mcp" }
  }
}
```

Windsurf and other clients should use Contra's [current installation guide](https://contra.com/features/mcp) for their own configuration format. The legacy Antigravity `serverUrl` example is in [.agents/mcp_config.example.json](.agents/mcp_config.example.json); verify OAuth support in your installed version. The SDK does not synchronize credentials with any editor. A static Bearer header will expire and must not be presented as an auto-refreshing integration.

## JavaScript SDK and CLI

Use Node.js 18.20+ with native `fetch`; use a maintained Node release in practice. No package installation is needed.

```bash
git clone https://github.com/alexandernevsky/contra-mcp-starter.git
cd contra-mcp-starter
npm test              # Offline regression tests; no Contra credentials needed
npm run auth          # Registers an OAuth client and opens the consent page
npm run health        # Read-only account smoke test; no prepare/confirm
npm run tools         # Current tool names and input schemas (all catalog pages)
npm run whoami
npm run services
npm run projects
```

`auth` changes authorization state: run it only when you intend to connect the SDK. It uses PKCE S256, a random checked state and a five-minute callback window. It listens on `127.0.0.1:4567`; set `PORT` to another port (or `0` for an available port) if needed. Success is reported only after token exchange and `whoami` verification. It never edits global Codex, Antigravity or other editor configuration.

Use `npm run contra -- auth --expect=USERNAME` (without `@`) to select an account. The SDK checks the protected resource, authorization server and callback issuer, then verifies `whoami` in memory before replacing the saved login. An existing saved username is the default expectation. A damaged token file is replaced only when `--expect` names the account. A successful new login invalidates old draft receipts.

`CONTRA_TOKEN_PATH` overrides all other paths. An explicit missing path fails on read. A checkout saves new logins in `contra_token.json` at the repository root. Installed packages use `$XDG_CONFIG_HOME/contra-mcp-starter/contra_token.json` (normally `~/.config/contra-mcp-starter/contra_token.json`), or `%APPDATA%/contra-mcp-starter/contra_token.json` on Windows. Installed copies can still read an old package-local file if the user file is missing. Both modes check `~/.gemini/config/contra_token.json` last. Before reinstalling, move any credentials from `node_modules` to a protected location and set `CONTRA_TOKEN_PATH` if needed.

Credentials are plaintext. Writes are atomic with mode `0600` on POSIX. Restrict the file ACL on Windows. Use **one process per token file**. Refreshes coalesce within one process. Editor credentials are managed separately.

After a 401 the SDK may renew a token and retry a read once. A 404 with a session ID allows one read retry in a new session. When possible the SDK renews a token with less than a minute left before sending a write. **The write itself is never replayed automatically.** Check the target after network errors, timeouts, 429 or 5xx responses before considering another write.

```js
import { ContraClient } from './scripts/contra-client.mjs';

const client = new ContraClient();
const tools = await client.listTools();
const me = await client.callTool('whoami');
```

The transport initializes MCP, sends the initialized notification, propagates session IDs and negotiated protocol versions, and accepts JSON or SSE. It requests protocol `2025-03-26` and accepts `2025-03-26`, `2025-06-18` and `2025-11-25`. Unsupported versions fail explicitly. Requests have a 30-second timeout covering headers and body, and a 16 MiB response limit. This is a bounded tools client, not a general MCP host with sampling, elicitation or persistent server-push support.

### Work with the Contra catalog

Use `tools` and `schema` for discovery. For `read` the CLI requires `readOnlyHint: true`, no `destructiveHint: true` and either one of the three reviewed names below or a `get_`, `list_`, `search_` or `resolve_` prefix. Review the tool's semantics before use.

```bash
npm run contra -- tools portfolio                          # find tools by name or description
npm run contra -- schema TOOL                              # live input schema
npm run contra -- read TOOL '{"username":"you"}' --full
npm run contra -- prepare SOMETHING_prepare @.private/draft.json    # creates a server draft, prints the preview
npm run contra -- confirm SOMETHING_confirm @.private/confirm.json --approved
```

`--full` prints all displayable blocks. `--show-error` reveals up to 4000 characters of tool error text, which can include account data. Keep local JSON inputs under `.private/`.

`confirm` requires `--approved`, `draftId` and the live schema's required fields. Set `confirm` to `true` if supplied. The CLI accepts only a complete preview printed by its own `prepare` for the same login and paired tool. The adjacent `*.drafts.json` folder stores one file per receipt, with a hashed name and an expiry time only. Receipts expire after at most 15 minutes or earlier at `expiresAt` and are consumed before the confirmation attempt. Obtain the owner's approval of the exact preview first. The CLI cannot verify human consent.

## Prepare, review, then confirm

Contra documents a two-step mutation flow and a 15-minute draft lifetime. A prepare call creates server-side draft state; it is **not an offline dry run**. A request to inspect or test does not authorize prepare, confirm, publishing, messaging or payments.

The SDK defaults to `whoami`, `list_services` and `list_portfolio_projects`. Use `{ reviewedRead: true }` only for another reviewed read with a matching name. Direct SDK callers must check the schema and annotations themselves. Writes require `{ allowMutation: true }`. Use `callToolRaw` for every block. `callTool` prefers structured content or a single text block. Direct SDK calls and native editors do not use CLI receipts.

For an owner-authorized update:

1. Discover the current schemas with `npm run tools` and read the target entity.
2. Prepare only the requested changes with an explicit `allowMutation: true` option.
3. Show all before/after fields and obtain approval for that exact preview.
4. Confirm in a **separate** call using the returned draft ID and live schema.
5. Read the entity back. If the draft expired or the preview changed, prepare again and get approval for the new preview.

Preparation example (arguments come from the live schema and the owner's request):

```js
const draft = await client.callToolRaw(
  'update_productized_service_prepare',
  reviewedUpdateArguments,
  { allowMutation: true },
);
console.log(draft); // Review locally; do not put account data into public logs.
// Stop here for review. There is deliberately no automatic confirm call.
```

Run the [service example](scripts/examples/prepare-service-update.mjs) with `--prepare SERVICE_SLUG @.private/changes.json`. Include at least one change and omit `slug` from JSON. The example stops after preview.

Treat arrays and content blocks as full replacements unless the current schema says otherwise. Preserve omitted data and stable entity IDs. Templates contain example copy and prices, not facts or permission to publish them.

## Current Contra capabilities and verification

The official [Contra MCP page](https://contra.com/features/mcp) describes profile/portfolio workflows, services, hiring, messaging, invoices and payment links. Do not hardcode a tool count: `tools/list` for the authenticated account is authoritative. The older README's “119 tools” was a historical observation, not a compatibility contract.

Claims about profile tags, slug formats and editing community posts also need live-schema verification. Do not assume a missing capability forever, invent an API, or silently fall back to browser writes.

### Media in a case study

Observed on December 28, 2026, while publishing case studies through the official connector and the web editor:

- `content` accepts Markdown. Images load from public URLs. YouTube and Vimeo links on their own line become embeds.
- Sending `content` replaces the whole body. An uploaded video or another embed does not survive, so edit such a body in the web editor and leave `content` out of the update. Other fields can still be changed through MCP.
- The connector has no media upload. Add your own video files and a video cover in the web editor.
- The web editor shows a live embed only for hosts that Contra allows. A `*.framer.app` page works. A custom domain becomes a link card.
- MCP accepts up to five tools and a 300-character description. The web editor asks for at most three tools, one industry and a shorter summary before it publishes changes. Staying within the editor's limits keeps both routes open.
- `list_portfolio_projects` returns up to 25 items and has no cursor. Compare the result with `totalCount`.

These are observations, not a contract. Check the live schema first.

### Checks

See [verification notes](docs/VERIFICATION.md) for the dated evidence and limitations. `npm test` is offline; `npm run health` is a separate live read-only check and returns only counts and verification flags. `npm run projects` requests published projects with a limit of 25. Add `-- --include-drafts` to include drafts. Health requests up to 10.

### Before pushing

In a full checkout run `npm run check:privacy` for the index and HEAD history and `npm run verify:release` for offline packaging, installation and local Git push tests. The optional `.githooks/pre-push` checks paths in the history of proposed branches and tags. In a dedicated clone without existing hooks, enable it with `git config --local core.hooksPath .githooks`. With existing hooks, integrate the check into the chain with the same Git input. Review the contents of allowed files and commit messages separately.

- [Agent rules](AGENTS.md)
- [English prompts](PROMPTS.md) / [Russian prompts](PROMPTS.ru.md)
- [Profile template](templates/profile.example.md), [services template](templates/services.example.md), [case study template](templates/case-study.example.md)
- [Changes](CHANGELOG.md)

## License

MIT © 2026 Alexander Nevsky. Independent community toolkit; not an official Contra SDK.
