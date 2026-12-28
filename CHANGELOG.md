# Changelog

## 1.2.0 — 2026-12-28

- Read JSON results that arrive next to resource links. Store each approval receipt in its own file so only one process can claim it. Allow login over a damaged token file only with `--expect`.
- Document the observed limits for media, embeds and lists. Add a diagram and a folder guide to both READMEs.
- Add the `contra` binary, package exports, live catalog discovery and separate read, prepare, confirm and auth commands.
- Check the OAuth resource, issuer, PKCE and token endpoint. Verify identity before saving, reject concurrent login changes and use a user configuration directory for installed packages.
- Avoid replaying writes after a 401 or session 404. Retry reads once per recovery path. Ignore late handshakes and suppress failed response bodies.
- Preserve multi-block output with `callToolRaw` and CLI `--full`. Escape terminal controls. Tool error text requires `--show-error` or explicit SDK access to `error.toolContent`.
- Require reviewed names and server annotations for CLI reads. Confirm only fully displayed drafts with an unexpired single-use receipt, the matching login and tool, and explicit `--approved`.
- Require `--include-drafts` in the projects example and a nonempty changes object in the service example.
- Restrict package files, add an optional Git history check and test package installation and push rejection offline.

## 1.1.0 — 2026-10-27, not released separately

- Document native remote OAuth for Codex, Claude Code/Desktop and Cursor. Remove the incorrect stdio launcher and static-token default; stop modifying global editor configuration.
- Verify OAuth state and PKCE, bind callbacks to loopback, bound callback waiting, suppress untrusted error text and report failures with a nonzero exit status.
- Save credentials atomically with owner-only POSIX permissions. Keep explicit/local/legacy token-path resolution and coalesce refreshes within one process.
- Initialize MCP sessions; handle JSON and incremental SSE, session/protocol headers, response IDs, catalog pagination, timeouts and response limits.
- Restrict high-level tool calls to three read tools by default. **Compatibility change:** other tools now need explicit `{ allowMutation: true }`; human preview approval is still required separately. The legacy boolean third argument remains a read-call retry flag.
- Set the Node minimum to 18.20 for the callback and test-runner APIs; validation used the existing Node 22.23.2 installation.
- Make `npm test` offline. Add live read-only `health` and catalog `tools` commands. Require an explicit target and flag for the prepare example.
- Replace permanent tool-count/media claims with schema discovery and dated verification evidence.

## 1.0.0 — 2026-09-16

Initial OAuth helper, client, agent instructions and content templates.
