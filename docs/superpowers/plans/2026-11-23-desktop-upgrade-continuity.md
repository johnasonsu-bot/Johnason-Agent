# Desktop upgrade continuity implementation plan

> **For agentic workers:** Use the agreed per-file ownership and verify each task before promotion.

**Goal:** Upgrade the desktop DSH to the verified candidate while retaining all user workspaces, sessions, attachments and local features; make future successful upgrades reach the same desktop entry.

**Architecture:** Keep official code independent. Validate candidate builds, community integration and a fresh copy of the daily profile before promoting. A managed desktop release record selects the exact repository commit, Node runtime, data profile and workspace together. The launcher checks that record and build provenance before opening. Failed candidates never replace the daily entry.

**Tech Stack:** Node.js, native DSH CLI, Python validation, macOS desktop launcher.

## Constraints
- Do not delete files, reset source, read plaintext credentials, or overwrite old sessions.
- Preserve original profiles, current recovered 28 sessions, five workspaces, pure background and encrypted Vault.
- Keep new browser pairing and community remote/SSH services disabled.
- Current alpha2 requires Node 24.22.3. The old rc5 runtime remains available.
- Existing four V2 child descriptors remain original; their complete history exports remain accessible.

## Review focus
- Candidate tests pass but desktop points to a previous checkout: one release record and launch-time SHA checks.
- Empty test profile accidentally promoted: require continuity evidence with session/workspace subset validation.
- Source changes after validation: check commit, gitlink and source/build receipt at promotion and launch.
- Daily profile gains content during validation: freeze only the verified old process, then copy and check a fresh snapshot.
- Promotion or startup failure: retain prior release manifest, launcher and old profile; fail without claiming success.

## Tasks
- [ ] Fix actual alpha2 test fixture API incompatibilities, retain production assertions; rerun app and sidecar regression with correct isolated environment.
- [ ] Keep remote-connection disabled in final platform and ecosystem overlays; verify token auth and no pairing endpoint.
- [ ] Frozen ecosystem provision, 64 registry + four local package digest checks, real Web and Ollama tests.
- [ ] Add tested desktop promotion/launch checks and document candidate versus activated status.
- [ ] Commit verified pin; run unmodified source gates, refresh receipts, independently review and push candidate.
- [ ] Preserve and snapshot daily data; verify new runtime can read all workspaces/history before desktop switch; check actual launched version.
- [ ] Update daily automation to execute the verified promotion path and report failure instead of leaving an unannounced stale desktop entry.
