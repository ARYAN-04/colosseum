# Session context

Running handoff for Colosseum. Captures the initial MVP and the platform overhaul prepared for the Stick Fight game rebuild and multi-laptop / couch-party play.

## Current state (`main`)

- **Latest platform commits:**
  - `ca072d3` `feat(sandbox): add dynamic seats and rollback`
  - `8ad51ba` `feat(server): support unbounded multi-node rooms`
  - `c426f64` `feat(play): add rollback host and paper UI`
  - `d67897a` `chore(stickfight): adapt to dynamic seat contract`
  - `e6a8e8e` `fix(play): block iOS double-tap and pinch zoom`
  - `eb017aa` `perf: cut controller-to-host input latency`
  - `bee8de5` `feat(play): add Wi-Fi LAN and Tailscale QR switch`
- **Next step:** Spawn Opus in a separate worktree off `main` using the gitignored brief `OPUS_GAME_PROMPT.md` to rebuild `games/stickfight/` (bright Flash/paper visuals, ragdoll KOs, weapons/throwables, parry/dash, 5 hazard arenas, Last Stick Standing rounds, deterministic bot AI), merge it back, rebuild, and re-run the Tailscale demo.

## Architecture & decisions

### Platform & sandbox (`packages/sandbox`)
- **Unbounded dynamic seats:** `Simulation` tracks a sorted `roster: SeatInfo[]` (`{ seat, kind: 'human' | 'bot', label }`) inside every snapshot. `TickContext` delivers sorted `seatInputs` and deterministic `seatEvents` (`join` / `leave`) stamped per tick, so drop-in and drop-out replay identically under rollback.
- **Game-agnostic HUD:** `GameModule` supports an optional `hud(state): HudSummary` hook (`arena`, `phase`, `scores`, `banner`). `apps/play` renders the top score strip and banners from this contract without reading Stickfight internals.
- **Multi-laptop rollback:** `RollbackSession` (`packages/sandbox/src/rollback.ts`) buffers confirmed local/remote inputs and seat events per tick, predicts missing remote inputs by repeating the last confirmed frame, rewinds via `Simulation.rewind()` on mismatches, and exports/imports full snapshots (`exportSnapshot()` / `importSnapshot()`) for late-joining laptop nodes.
- **8-byte wire format preserved:** `u16 seq | u16 buttons | i8 moveX | i8 moveY | i8 aimX | i8 aimY`. Added `BTN_DASH` (`1 << 4`) and `BTN_THROW` (`1 << 5`) alongside `BTN_JUMP`, `BTN_ATTACK`, `BTN_GUARD`, `BTN_START`.
- **Deterministic math:** Added `datan`, `datan2`, `dasin`, `dacos`, `dsqrt`, and `dhypot` to `packages/sandbox/src/math.ts` (and tightened `dsin`/`dcos` to `< 1e-9`) so game code never needs banned `Math.*` functions.

### Go router (`server/main.go`)
- **Unbounded rooms:** Removed the 2-controller cap. Supports any number of laptop simulation nodes (`role=host` or `role=node`, optional `join=1` for strict room join) and any number of phone controllers (`role=controller&room=CODE&node=NODEID`).
- **Dumb relay only:** Assigns lowest free seat IDs, supports `claim-seat` / `release-seat` for local keyboards and bots, fans out node-to-node binary frames (`0x02`) unmodified, wraps controller WebSocket binary fallback frames with `[0x01, seat(u16 LE), payload(8B)]`, reassigns controllers on laptop failover, and keeps empty rooms alive for a 10s reattach grace period.
- **URL discovery:** `GET /api/info` returns `-public-url` / `COLOSSEUM_PUBLIC_URL`, Tailscale CGNAT IPs (`100.64.0.0/10`), and LAN IPs so host QR codes auto-populate without manual typing.

### Host & phone controller (`apps/play`)
- **Theme:** Bright Flash/paper ink aesthetic (`#f6f2e8` paper, `#141414` ink borders, unbounded deterministic seat colors in `apps/play/src/palette.ts`).
- **Host UI:** Full-bleed canvas, dynamic N-player score strip, collapsible QR/lobby drawer (`Tab` to toggle), `+ add bot` and `+ keyboard` controls, auto-detected controller base URL chips, and a "join another laptop's room" form.
- **Phone controller:** Landscape-first 5-button gamepad (left stick + Attack, Jump, Parry/Block, Dash, Throw/Pickup, plus Start in top bar) with portrait fallback and screen wake lock.
- **Transport:** WebRTC unreliable data channel primary (`RTC`), with automatic 2s fallback (and drop-recovery) to 8-byte binary frames over the existing WebSocket (`WS`).

### Stickfight shim & Opus handoff (`games/stickfight`)
- `games/stickfight` currently has only a minimal compatibility adapter on top of the new dynamic-seat contract (category collision groups for unbounded seats, basic bot AI, `hud()`).
- Full game overhaul spec lives in the gitignored `OPUS_GAME_PROMPT.md`.
- Note for `apps/play/src/host.ts` `?debug` probe: keep `createStickfight` and `StickState` exported with `fighters[].seat` and `fighters[].rig.torso`.

## Verification

- `bun run check` (`tsc --noEmit`, `bun test`, `lint:game`): 30/30 tests pass (including multi-laptop `RollbackSession` convergence with delayed inputs + mid-match join, unbounded dynamic seats, snapshot transfer, math accuracy, and determinism lint).
- `go test -C server -race ./...`, `gofmt`, `go vet`: all pass.
- `bun run --cwd apps/play build`: production build passes cleanly.
- Live Tailscale HTTPS demo verified against `https://aryans-macbook-air.tail63f3b7.ts.net/` (`/healthz` + `/api/info`), then shut down cleanly (`tailscale serve --https=443 off`).

## Quick commands to resume later

1. **Spawn Opus in a worktree:**
   ```sh
   git worktree add ../colosseum-stickfight -b feat/stickfight-overhaul
   ```
   Point Opus at `OPUS_GAME_PROMPT.md` and restrict edits to `games/stickfight/`.

2. **Rebuild and run Tailscale HTTPS demo:**
   ```sh
   bun run --cwd apps/play build
   go -C server build -o ../bin/colosseum-server .
   ./bin/colosseum-server -addr :8080 -dist apps/play/dist -public-url https://aryans-macbook-air.tail63f3b7.ts.net
   tailscale serve --bg 8080
   ```
   Stop Tailscale proxy when finished: `tailscale serve --https=443 off`.
