# 2026-11-23 DSH alpha.2 desktop upgrade

Candidate: `codex/dsh-ecosystem-20261123`, official `0.2.3-alpha.2` / `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`. Desktop activation is tracked separately by the managed desktop release record; candidate build success alone is not desktop upgrade success.

## Root cause

The old Desktop command pinned rc5's checkout, commit and Node directly. `current.json` was only a receipt and not read by that command. Daily synchronization deliberately produced isolated candidates and did not publish the desktop entry. Alpha2 also raised Node requirements and changed test-facing projection APIs, preventing this candidate from passing until the fixtures were corrected.

## Verified candidate results

- Official frozen installation and build: 10 passed, 383 client artifacts, two public values; Node 24.22.3, pnpm 11.28.5.
- Application: 337 tests, 336 passed, zero failed, one explicitly disabled real business-database integration. Targeted original failures: 54/54. A stronger token-entry presence assertion subsequently passed the complete 12-test profile suite.
- Sidecar: 64/64, including an actual native historical session round-trip. Production sidecar needed no compatibility change.
- Subscriptions: 679/679; runtime digest unchanged, Keychain-only storage retained.
- Community dependency comparison: all 64 registry keys/integrities and all four local runtime directory digests unchanged from rc5.
- Full Web community combination: unauthenticated 401, token exchange and authenticated 200, browser pairing endpoint 404, subscription settings/market/skin/refresh passed, no JS/console/request/HTTP errors.
- Real local Ollama `gemma4:e4b`: exact `OLLAMA_DSH_OK`, persisted native test turn.
- Sync unit checks 15/15; source-gate unit checks 48/48. One source-unit fixture used a narrowly scoped preservation hook to move its synthetic `new.txt` before git checkout, because deletion is not authorized. This does not substitute for the unmodified real-repository source gate.

The tested pin was committed locally as `da02eb9` before running unmodified real-repository gates. Sidecar rebuild, check-platform, doctor, source-manifest generation and source verification all exited 0; the real source acceptance suite passed 3/3. Desktop activation is recorded independently in the managed release record; do not infer it from a candidate build alone.

## Changes and retained behavior

Official source remains unmodified. Local platform and ecosystem overlays disable new upstream `remote-connection`; native `authentication-token` remains installed and enabled. Community relays, remote tasks and SSH remain off. The three app fixture corrections initialize SessionProjections before SystemPrompt, resolve the schema package before installing a Node resolve hook, and handle native text-block user messages. Existing assertions and timeouts are unchanged. Sandbox tests now use a private HOME outside `/tmp`, which is an intentionally writable sandbox area.

Desktop publishing uses a single checked release record and a stable launcher, with backups before promotion. Exact parent HEAD, gitlink, release manifest, build provenance, runtime and profile must agree. The restored daily data root is retained to preserve its Codex Keychain namespace and existing tool environment. Candidate compatibility is exercised on a separate copy before runtime switching; no tokens are exported, no old files deleted, and no workspace directory rewritten.

The 28 current sessions include all original 27 recovered sessions and one user addition across five workspaces. Four original V2 child descriptors remain incompatible with the native V3 child panel; their complete Markdown/ZIP/HTML history remains available. This upgrade does not claim to remove that existing limitation. Claude large-image options are outside the enabled Codex-only subscription path and remain a separately documented compatibility consideration.

## Evidence

Private evidence: `/Users/sushi/.local/share/johnason-dsh-sync/runs/20261123-alpha2/`. Contains frozen official build logs, isolated app/sidecar/subscription results, exact dependency comparison, Web screenshots, Ollama receipts and source checks. Original user recovery evidence is retained at `/Users/sushi/.local/share/johnason-dsh-recovery/20261120/`.

## Daily profile continuity (2026-11-24)

The old desktop was stopped when this resumed run began. A private pre-upgrade snapshot is retained under `~/.local/share/johnason-dsh-launcher/backups/pre-alpha2-20261124T005805Z`; its SQLite backup passed integrity_check. Existing tool directories and their environment files remain in place; their secrets were neither read nor duplicated.

The independent compatibility copy retained all original 28 sessions/6082 events. Browser initialization added one empty session with three policy metadata events plus one end-seed event on an existing session; these are preserved and reported as 29 sessions/6086 events, with no prompt/model/tool events. The earlier strict count-only failure was retained rather than relabeled.

For daily use, the absolute profile `~/.johnason-dsh-restored-20261120` remains unchanged, preserving the Codex Keychain namespace. Only generated profile packages and their five pnpm path metadata files were replaced with the verified candidate versions. Both prior profile trees and launch records are retained. User cordis settings, tools, skills, pure background, encrypted Vault and all business history remain in place. Registry versions/integrities remained identical for all 64 packages. The three local file dependencies now point to the same alpha2 checkout as the launcher.

A final native Web test on the actual daily directory read all five workspaces and all 24 main sessions using the candidate runtime. Its temporary subscription-disable patch applied only to that test process. After it exited, the original 28 session headers and all 6082 events were intact and session/workspace file hashes were unchanged. Normal desktop startup retains its original Codex configuration; no new OAuth login or Codex inference is claimed by this history test.

## Desktop release guard verification

The desktop release and sync suite passed 45/45 (30 desktop, 15 sync). Tests cover real compressed session metadata with a malformed multi-megabyte body tail (only official header metadata is read), child-session parent ownership, precise official Node engines, local package source binding, unknown legacy state rejection, validation-time/CAS conflicts, preserving prior entries on publication failure, argument quoting, occupied-port identity and credential redaction. Independent review of the exact tested files found no remaining blocking issue. Publication rollback is not a promise of automatic recovery from a later runtime crash.

The managed launcher reads its release manifest rather than hardcoding a dated checkout. The previous launcher and manifest are retained before publication, and every launch checks exact code/build/runtime/profile continuity. The daily automation must separately report candidate-ready, desktop-published and actual-running stages.
