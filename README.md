# Colosseum

A deterministic, physics-based stick-fight brawler. The laptop browser is the
only place the game runs. Two phones are thin WebRTC controllers, and a small
Go server does nothing except pair them.

- **Host:** browser + Rapier 2D, fixed 60 Hz simulation, snapshots, rollback.
- **Controllers:** phones with a touch stick and three buttons, 8 bytes per tick.
- **Router:** Go, WebSocket signaling and opaque relay only. No physics, no
  state, no authority.

## Quick start

Requirements: Node 22+, pnpm, Go 1.27+, and Bun (tests and scripts).

```sh
pnpm install
pnpm dev
```

`pnpm dev` runs the Go router on `:8080` and Vite on `:5173`; Vite proxies
`/ws` to the router so the browser only talks to one origin.

1. Open `http://localhost:5173` on the laptop.
2. Put the laptop and both phones on the same Wi-Fi.
3. If the page URL is `localhost`, edit **controller base URL** in the lobby to
   the laptop's LAN address, for example `http://192.168.1.20:5173`.
4. Scan the QR code with each phone. First phone is P1, second is P2.
5. Without a phone, P1 can be played with `A`/`D`, `W`, `J`, `K`.

Production-style single-process run:

```sh
pnpm build
pnpm preview   # Go serves apps/play/dist and signalling on :8080
```

Open `http://<laptop-ip>:8080` and scan the QR code.

## Controls

| Action | Keyboard | Phone |
| --- | --- | --- |
| Move | `A` / `D` or arrows | left stick |
| Jump | `W`, `↑`, space | Jump |
| Attack | `J` | Attack |
| Guard | `K` | Guard |

First to five kills wins. A dead fighter respawns after 2.5 s; the match resets
six seconds after a winner is decided.

## Architecture

```
 phone 1 ─┐                        ┌─ WebSocket JSON ─┐
           ├─ WebRTC data channel ─┤                  ├─ Go router
 phone 2 ─┘   8-byte input frames   └─ WebSocket JSON ─┘  (rooms, SDP, ICE)
                    │
                    ▼
             host browser ──► sandbox ──► stickfight game
             (60 Hz loop)     (Rapier world,   (init/tick/render only)
                               snapshots, hash)
```

| Path | Role |
| --- | --- |
| `packages/sandbox` | Platform: Rapier world, fixed-step loop, snapshot ring, rewind, hashing, seeded RNG, deterministic math, AST linter |
| `games/stickfight` | Game module: jointed rig, movement, swings, combat, respawns, match rules, canvas rendering |
| `apps/play` | Host page and phone controller, Vite multi-page build |
| `server` | Go signaling router and optional static file server |
| `scripts` | `dev.ts` spawns Vite + Go; `serve.ts` builds and serves |

The sandbox exposes exactly three game hooks:

```ts
interface GameModule<S> {
  name: string;
  init(ctx: InitContext): S;
  tick(ctx: TickContext<S>): void;
  render(ctx: RenderContext<S>): void;
}
```

Games never step the world, own the event loop, or cache `RigidBody` objects.
Everything mutable lives in the state object returned by `init`.

## Determinism contract

Every tick runs in this order, and the snapshot is taken last:

1. `module.tick()` reads the previous step's collisions and applies forces.
2. `world.step()` integrates.
3. collision events are drained and stored for the next tick.
4. world snapshot, game state, RNG state and events are recorded for rollback.

Snapshotting after the step means no pending forces survive a rewind, so a
replayed tick cannot apply an impulse twice.

Rules the game obeys, and `pnpm lint:game` enforces with an AST pass:

- no `Math.random`, `Date`, timers, DOM access, `async`, or dynamic imports;
- no `Math.sin`/`cos`/`tan`/`pow`/`log`/`exp`/`hypot`; use the sandbox's
  deterministic `dsin`, `dcos`, `datan2`, `dsqrt`, etc.;
- only relative runtime imports plus `@colosseum/sandbox` and the Rapier
  binding;
- no module-level mutable state in the game.

Game state stores numeric Rapier handles, never body or collider objects, and is
plain `structuredClone`-able data.

`@dimforge/rapier2d-deterministic-compat` is used instead of the plain package
because it inlines the wasm as base64. That keeps Bun tests and Vite builds
working without wasm loading plugins, and it is the same deterministic physics
engine.

## Input wire format

Each controller sends one 8-byte frame per tick over an unreliable, unordered
data channel:

| Offset | Type | Field |
| --- | --- | --- |
| 0 | `u16` LE | sequence |
| 2 | `u16` LE | buttons (`JUMP=1`, `ATTACK=2`, `GUARD=4`, `START=8`) |
| 4 | `i8` | `moveX` (-127..127) |
| 5 | `i8` | `moveY` |
| 6 | `i8` | `aimX` |
| 7 | `i8` | `aimY` |

The host keeps the newest frame per seat by sequence number, so dropped or
reordered frames are harmless. Movement is analog; aim axes are reserved.

## Signaling protocol

`GET /ws?role=host` creates a room. `GET /ws?role=controller&room=CODE` joins
it. Messages are JSON, forwarded by the router with `from` and `seat` added.

| Direction | Message |
| --- | --- |
| server → host | `{ type: "room", code, peerId, seats }` |
| server → controller | `{ type: "joined", peerId, seat, room }` |
| server → host | `{ type: "peer-joined", peer, seat }` |
| host → controller | `{ type: "offer", to, sdp }` |
| controller → host | `{ type: "answer", sdp }` |
| both ways | `{ type: "ice", candidate }` |
| server → host | `{ type: "peer-left", peer, seat }` |
| server → controller | `{ type: "room-closed" }` |
| server → client | `{ type: "error", message }` |

Binary WebSocket frames are passed through unmodified. Today controllers send
input over WebRTC, but the same channel is reserved for host-to-host sync.

## Tests

```sh
pnpm check        # typecheck, sandbox + game tests, determinism lint
pnpm test:go      # Go router tests
```

The suites cover seeded RNG, hashing, input codec, linter rules, snapshot
pruning, replay equivalence, joint stability, movement, jumping, sword hits,
guard mitigation, kills, respawns, and rollback across combat and deaths.

For a live probe, add `?debug` to the host URL. It exposes a read-only
`window.__colosseum()` returning the tick, hash, game state and torso positions.
It exists for end-to-end checks and is absent without the query flag.

## Limits

- ICE uses host candidates only: phones and laptop must share a network. Add
  STUN/TURN to `RTCPeerConnection` before playing across NAT.
- The host is authoritative. Predicted clients would replay the platform's
  input log; the rollback engine and tests are already in place for that.
- One arena, two seats, one game. New games implement `GameModule<S>`; racing or
  dungeon modes need no changes to the sandbox or router.
- 8-byte frames and buttons are intentionally minimal; adding sticks, abilities
  or racing inputs means widening the frame and the `BTN_*` flags.
