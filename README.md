# Carom — Neon Paddle Duel

A neon top-down paddle duel for the browser. Two paddles, a curving ball with spin, and two fixed obstacles to bank around. First to 11 (win by 2) wins.

## Install

```bash
npm ci
```

## Development

```bash
npm run dev      # Vite dev server at http://localhost:5173
```

## Production Build

```bash
npm run build    # outputs to dist/
```

Serve `dist/` as a static directory (e.g. `npx vite preview` or any static server) — `index.html` at its root is the entry point.

## Controls

### Menus / Pause / Game Over
- `Up` / `Down` or `W` / `S` — move selection
- `Enter` / `Space` — confirm
- `Esc` — back

### In Match
- **Solo** — `W` / `S` or `Up` / `Down` moves the left paddle (AI on right)
- **Versus** — `W` / `S` moves left paddle, `Up` / `Down` moves right paddle
- `P` or `Esc` — pause (Resume / Restart / Quit)
- `M` — mute toggle (any screen)
- `` ` `` — toggle debug overlay

### Spin
Swipe the paddle vertically as you strike the ball to curve its flight. Stationary hits go straight; moving hits add spin that decays over time but persists through wall and obstacle bounces.

## Debug API

The game exposes `window.__carom` as described in `specs/instrumentation.md` (reset, step, setAutoStep, snapshot, startMatch, serve, setScore, setPaddle, setBall, setAiControl, keyDown/keyUp/press) and a monospace debug overlay toggled with `` ` ``.

## Tech

TypeScript + Canvas 2D, Vite, no runtime dependencies. Physics at a fixed 120 Hz, deterministic and seedable.
