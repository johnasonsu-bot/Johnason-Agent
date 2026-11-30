# DSH alpha.3 integration verification

Candidate: `codex/dsh-ecosystem-20261130`, official `0.2.3-alpha.3` / `841f76d3c51966375ebed9b25512ebce4ac02079`. Desktop activation is a separate stage: the managed release record and actual listener, not this candidate document, identify the daily version.

## Verified build and compatibility

- Official frozen installation and build: 10 passed, zero failed/skipped, 408 client artifacts and two public values. Node 24.22.3 and pnpm 11.28.5 satisfy the unchanged upstream requirements.
- App: 341 tests, 340 passed, zero failed, one skipped opt-in real Data Platform/Forge database integration. No real business database acceptance is claimed.
- Sidecar: 64/64 passed, including native historical session round-trip and tool policy checks.
- Subscriptions: 679/679 passed in the in-memory credential suite. Its shipped runtime digest remains `8baf6db4d4df51d50b49ade1028799e1ab0dbf3f96fc46c7a953a7233b17f45a`; no real Keychain access or OAuth login was exercised.
- Desktop and sync regression: 45/45 passed. Community pin regression: 33/33 passed after observing the expected failures before the new pin.
- Full community Web: anonymous 401, authenticated 200, disabled pairing endpoint 404; subscription settings, market, skin, refresh passed with no uncaught JS, console, local request or HTTP errors. Isolated process exited 0.
- Real local Ollama `gemma4:e4b`: native isolated turn and persisted history verification passed.

## Adaptations and preserved boundary

Official source is unchanged. The local memory and sidecar adapters use `NativeToolRegistry` and `tools.setRoot` in place of the removed executor API. Model-visible tool filtering and execution-time guards remain distinct; direct denied calls, PTC root replacement, late replacement, session isolation and policy rollback remain covered.

The native runner returns the official parser's `mode: 'exit'` result before loading local plugins or preparing a profile. Tests verify global help/version do not write profile content. App-specific `web --help` remains governed by the official command implementation. React 19 fixtures bundle the frozen real dependencies in memory instead of loading removed UMD files.

The first community installation resolved `ws@8.23.1`; the dependency comparison rejected it before Web execution. The local policy now pins the previously verified `ws@8.23.0`. A new profile then matched all 64 registry keys/integrities and all four local source/runtime packages. The only accepted lock-policy difference is that exact additional pin to an already-present baseline package; unrelated override changes remain rejected. Both failed comparisons and negative tests are retained.

Remote pairing, community relays/tasks/SSH and native account startup remain disabled. Official loopback binding, authentication and credential defaults are unchanged. Newly added SQLite persistence, SSH environments and IM are not in the default base/Web configuration. The additional default `apply_patch` tool uses the existing filesystem authorization boundary. No new OAuth scope or account was enabled.

## History and release gates

Upstream still defaults to JSONL session format V4; there is no new mandatory conversion. Alpha.3 can create `origin: 'side'` sessions, which alpha.2 does not understand. A later rollback must preserve those new logs rather than assuming the old binary can read all new data.

The daily profile remains `~/.johnason-dsh-restored-20261120`. New sessions and workspaces must be included dynamically in continuity checks; the old 28-session/five-workspace recovery baseline is not a cap. Candidate acceptance alone does not authorize replacing an active task or publishing a blank test profile. Source provenance, copy-based history compatibility, final daily-profile validation and actual desktop startup must all pass before desktop promotion is reported complete.

Private evidence: `~/.local/share/johnason-dsh-sync/runs/20261130-alpha3/`, including official build, local compatibility, subscriptions, desktop regression, dependency comparison, upstream review, community Web and Ollama results. Existing profiles, old worktrees and all test artifacts are retained.
