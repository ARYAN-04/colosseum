# Colosseum

A deterministic, physics-based stick-fight brawler built on Rapier 2D. Laptop
browsers run the 60 Hz simulation, smartphones act as thin WebRTC/WebSocket
controllers (8-byte input frames), and a dumb Go router pairs rooms and relays
signaling and binary frames with zero server physics.

- **Host:** Browser + Rapier 2D, fixed 60 Hz simulation, snapshots, rollback,
  unbounded dynamic seats, single-laptop couch play or multi-laptop sync.
- **Controllers:** Landscape-first phone gamepad (analog stick + Attack, Jump,
  Parry/Block, Dash, Throw/Pickup, Start) over WebRTC DataChannel with automatic
  WebSocket binary fallback and live RTT telemetry.
- **Router:** Go WebSocket signaling and opaque relay only. No physics, no game
  state, no authority.

## Quick start

Requirements: Node 22+, pnpm, Go 1.24+, and Bun (tests and scripts).

```sh
pnpm install
pnpm dev
```

`pnpm dev` runs the Go router on `:8080` and Vite on `:5173`; Vite proxies
`/ws` and `/api` to the router so browsers only talk to one origin.

1. Open `http://localhost:5173` on the host laptop.
2. In the Lobby view, scan the QR code with any number of phones, click
   **+ add bot**, or click **+ keyboard** to add a local keyboard fighter.
3. Use the **Wi-Fi LAN / Tailscale** toggle above the QR code to switch between
   local Wi-Fi and Tailscale URLs.
4. Click **START MATCH** (or press `Enter` / controller `Start`) when everyone
   is ready.

Production-style single-process run:

```sh
pnpm build
pnpm preview   # Go serves apps/play/dist and signaling on :8080
```

You can also pass `-public-url https://<your-host>` (or `COLOSSEUM_PUBLIC_URL`)
to `colosseum-server` when fronting it with HTTPS (such as `tailscale serve`).

## Controls

| Action | Keyboard | Phone |
| --- | --- | --- |
| Move / Aim | `A` / `D` / `W` / `S` or arrows | Left stick |
| Jump / Double Jump / Wall Climb | `W`, `↑`, `Space` | Jump |
| Attack / Shoot | `J` | Attack |
| Parry / Block | `K` | Guard |
| Dash / Wall-Climb Dash | `L` | Dash |
| Pick up / Throw weapon | `U` | Throw |
| Pause / Resume | `P` or `Esc` | Host pause button |
| Lobby / QR drawer | `Tab` | Host room pill |

First to 5 round wins takes the match. Fighters have 220 HP (displayed in
circular health rings at the bottom of the screen) and rotate across 8 arenas:
Dojo Steps, Great Bridge, Twin Towers, Forge Pit, Bounce Hall, Saw Mill, Grand
Keep, and Sky Citadel.

## Architecture

```
 phone 1..N ─┐                              ┌─ WebSocket JSON/Bin ─┐
              ├─ WebRTC DataChannel (8 B) ──┤                      ├─ Go router
              └─ WS binary fallback (0x01) ─┘                      │  (rooms, SDP,
                                  │                                │   ICE, relay)
                                  ▼                                │
   laptop node 1..M ──► @colosseum/sandbox ──► @colosseum/stickfight
   (60 Hz + rollback)   (Rapier world,         (init/tick/render/hud)
                         snapshots, hash)
```

| Path | Role |
| --- | --- |
| `packages/sandbox` | Platform: Rapier world, fixed-step loop, snapshot ring, `RollbackSession`, FNV-1a hashing, seeded RNG, deterministic math, AST linter |
| `games/stickfight` | Game module: 2-bone IK paper-ink fighters, 9-part ragdoll KOs, double jump, wall climb, melee/parry/weapons, 8 arenas, deterministic AI bots, HUD summary |
| `apps/play` | Host shell (Lobby view, Pause modal, circular HP rings, QR switcher, WebRTC/WS rollback host) and mobile controller page |
| `server` | Go signaling router, `/api/info` LAN/Tailscale discovery, and static file server |
| `scripts` | `dev.ts` spawns Vite + Go; `serve.ts` builds and serves |

The sandbox exposes four game hooks (`hud` is optional):

```ts
interface GameModule<S> {
  name: string;
  init(ctx: InitContext): S;
  tick(ctx: TickContext<S>): void;
  render(ctx: RenderContext<S>): void;
  hud?(state: S): HudSummary;
}
```

## Determinism contract

Every tick runs in this order, with the snapshot taken last:

1. `module.tick()` processes deterministic `seatEvents`, reads the previous
   step's collisions, and applies inputs/forces.
2. `world.step()` integrates physics.
3. Collision events are drained and stored for the next tick.
4. World snapshot, game state, RNG state, roster, and events are recorded for
   rollback (paused automatically when only 1 laptop node is connected).

Rules enforced by `bun run lint:game` via an AST pass:

- No `Math.random`, `Date`, timers, DOM access, `async`, or dynamic imports.
- No `Math.sin`/`cos`/`tan`/`pow`/`log`/`exp`/`hypot`; use `@colosseum/sandbox`
  deterministic helpers (`dsin`, `dcos`, `datan2`, `dsqrt`, etc.).
- Only relative runtime imports plus `@colosseum/sandbox` and the Rapier
  binding.
- No module-level mutable state; game state holds numeric Rapier handles only.

## Wire protocol

### Controller input frame (8 bytes)

| Offset | Type | Field |
| --- | --- | --- |
| 0 | `u16` LE | sequence |
| 2 | `u16` LE | buttons (`JUMP=1`, `ATTACK=2`, `GUARD=4`, `START=8`, `DASH=16`, `THROW=32`) |
| 4 | `i8` | `moveX` (-127..127) |
| 5 | `i8` | `moveY` (-127..127) |
| 6 | `i8` | `aimX` (-127..127) |
| 7 | `i8` | `aimY` (-127..127) |

### Binary WebSocket tags (`server/main.go`)

- `0x01`: Controller WS fallback `[0x01, seat(u16 LE), frame(8B)]` -> target laptop node.
- `0x02`: Node-to-node tick input batch `[0x02, tick(u32 LE), count(u8), ...{ seat(u16 LE), frame(8B) }]`.
- `0x03`: 5-byte RTT ping `[0x03, timestamp(u32 LE)]` echoed by Go (WS) or host DataChannel (RTC).

### Signaling endpoints

- `GET /ws?role=host` or `role=node&room=CODE&join=1`: create or join a room as a simulation node.
- `GET /ws?role=controller&room=CODE&node=NODEID`: join as a phone controller.
- `GET /api/info`: returns listen port, public URL, Tailscale IPs, and non-bridge LAN IPs.
- `GET /healthz`: returns `ok`.

## Verification

```sh
bun run check        # tsc --noEmit, sandbox + stickfight tests, determinism lint
go test -C server -race ./...
pnpm build           # production bundle in apps/play/dist
```

Add `?debug` to the host URL to expose a read-only `window.__colosseum()`
diagnostic probe (tick, hash, room, roster, rollbacks, state, torso positions).
