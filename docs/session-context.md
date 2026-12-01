# Session context

Historical handoff from the initial Colosseum build session. It records what was built, what was verified, and what was left open.

## Objective

Build the Colosseum MVP: a deterministic, physics-based 2-player stick fight playable in a browser host with smartphones as WebRTC controllers and a small Go signaling router.

## Requirements

- Full vertical slice with jointed stick fighters (torso, head, arms, sword linked by revolute joints; swings driven as motor impulses).
- Go backend is a dumb 8-byte input router. No server-side physics, state, or authority.
- Deterministic rollback in the platform. Rapier world and game state are snapshotted, rewound, and replayed. Game code does not implement rollback.
- Strict sandbox interface: only `init()`, `tick()`, `render()`. The platform owns the world and event loop.
- Determinism guardrails. An AST linter blocks `Math.random`, DOM access, and other non-deterministic APIs in game code.
- Architecture should extend later to racing sims and dungeon builders.
- Use `@dimforge/rapier2d-deterministic-compat`. Phones connect over WebRTC P2P. Go relays signaling and can pass through binary frames.
- Use pnpm. Use Bun for TS tests and scripts. Use Go stdlib plus a WebSocket dependency.

## Decisions

- Use the compat Rapier build because it inlines wasm and works cleanly under Bun and Vite. Call `await init()` before use.
- Tick order: `module.tick()` -> `world.step()` -> drain collisions -> snapshot. Snapshotting last prevents replayed pending forces.
- Store numeric body/joint/collider handles in state and resolve through `ctx.world` each tick. `World.restoreSnapshot` preserves handles.
- 8-byte wire format: `u16 seq | u16 buttons | i8 moveX | i8 moveY | i8 aimX | i8 aimY`. Buttons: `JUMP=1`, `ATTACK=2`, `GUARD=4`, `START=8`.
- Platform supplies deterministic `SeededRng` and math helpers (`dsin`, `dcos`, etc.). The linter bans non-deterministic APIs and unsafe math.
- Two seats, fixed facing, first to 5 kills, 2.5 s respawn (150 ticks), auto match reset after 6 s (360 ticks).
- Host uses a latest-input jitter buffer with u16 sequence wraparound handling. The rollback engine is tested but not on the live critical path.
- Go server: 4-char room codes, WebSocket signaling relay, peer join/leave/room-closed messages, binary passthrough to host, static serving for built play app.
- Vite dev proxies `/ws` to `127.0.0.1:8080`. Production Go serves `apps/play/dist` with controller fallback at `/controller/`.
- Mobile QR link derives from an editable base URL stored in `localStorage` because `location.origin` may be localhost. Phones must reach the laptop LAN address.
- Host renders HUD as a DOM overlay. Game `render()` draws arena, fighters, and effects.
- Opt-in `window.__colosseum()` diagnostics are exposed only with `?debug`.

## Work completed

- Workspace scaffolding, manifests, dependencies, and Rapier compat smoke check.
- Sandbox package: types, input codec, seeded RNG, deterministic hash, deterministic math, simulation/rollback driver, determinism AST linter.
- Sandbox tests pass: determinism, rollback replay, snapshot pruning, codec, RNG, hash, lint.
- Stickfight game: jointed rig, rigid legs/feet, self-righting, movement/jump, motor-driven sword swing, hit detection (collision events plus direct intersection checks), headshot/guard/stun/knockback, kills/respawns, match winner/reset, effects, arena walls, rendering.
- Game typecheck and determinism lint pass. Game tests pass, including determinism, 300-tick rewind/replay, stability, movement, jump, damage, guard, kills, respawns, and rollback across combat deaths.
- Go router: room create/join/rejoin, offer/answer/ICE relay, peer lifecycle messages, binary passthrough, static file serving. `gofmt`, `go vet`, and `go test ./...` pass.
- Host app: Rapier boot, 60 Hz accumulator loop, keyboard fallback for P1, latest-input buffer, QR via `uqr`, copy link, seat status, health/kill HUD, winner banner, tick metrics, `?debug` hook.
- Controller app: room code gate/join, WebSocket signaling, peer answer and ICE buffering, data channel, analog joystick, Jump/Attack/Guard touch buttons, 60 Hz 8-byte send, seat-colored UI, vibration.
- Shared signaling helper, Vite multi-entry config with `/ws` proxy, dev/serve scripts.
- `pnpm typecheck`, `pnpm check`, `pnpm --filter @colosseum/play build`, and Go tests pass.

## Verification

- Automated: `pnpm check`, `pnpm --filter @colosseum/play build`, `cd server && gofmt -l . && go vet ./... && go test ./...`.
- Browser smoke (Playwright, local): host receives room code, telemetry spawns fighters, controller links over WebRTC, host sees seat linked, simulation ticks, joystick moves fighter, attack registers swing, second controller joins P2, disconnect frees P1 for keyboard, keyboard fallback moves fighter.
- Manual browser probe: keyboard movement and attack produce damage in the live host; HUD health bars update.

## Known limits

- ICE uses host candidates only. Laptop and phones must share a network. Add STUN/TURN before playing across NAT.
- The host is authoritative. The rollback engine is present for future predicted clients, but live play does not take rollback on the critical path.
- One arena, two seats, one game. New games should implement `GameModule<S>`.
- The 8-byte input frame is intentionally small. More inputs require widening the frame and button flags.
- Playwright browser binaries may not match an ad hoc Playwright package version in temporary environments. Install the matching browser before running smoke scripts.

## Relevant files

- `packages/sandbox/src/simulation.ts`: rollback driver, snapshot ring, Rapier load, tick order, hash, rewind.
- `packages/sandbox/src/types.ts`: `GameModule`, `InitContext`, `TickContext`, `RenderContext`.
- `packages/sandbox/src/input.ts`: 8-byte codec, button flags, neutral input.
- `games/stickfight/src/module.ts`: gameplay, combat, deaths/respawn, match/reset, motor control.
- `games/stickfight/src/rig.ts`: joint/body creation, motors, limits, spawn/reset, arena walls.
- `games/stickfight/src/constants.ts`: arena, body, combat, motor, movement constants.
- `games/stickfight/src/render.ts`: canvas drawing.
- `apps/play/src/host.ts`: host loop, signaling/WebRTC, inputs, HUD, debug hook.
- `apps/play/src/controller.ts`: phone UI, joystick/buttons, 60 Hz sending.
- `apps/play/src/signal.ts`: shared signaling protocol types/helpers.
- `server/main.go`: Go router and static serving.
- `scripts/dev.ts`, `scripts/serve.ts`: dev and preview launchers.
