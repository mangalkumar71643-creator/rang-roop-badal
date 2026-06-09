---
name: Snake Shift Phase 2 architecture
description: Key decisions for the Snake Shift game mode (bot, shapes, collision, scoring)
---

## gameTickFnRef pattern
`tickFnRef.current` is reassigned every render (`tickFnRef.current = () => { ... }`), and `setInterval(() => tickFnRef.current(), TICK_MS)` is used instead of directly passing the function. This ensures the game loop always calls the latest version with fresh render-cycle values, eliminating stale closure bugs.

**Why:** Using `useCallback` for the tick function with a `setInterval` inevitably stale-captures refs/state. The ref pattern sidesteps this entirely.

## World ref (single mutable object)
All game state (player path, bot path, shapes, camera, scores) lives in `worldRef.current: World`. `forceRender()` (`setTick(t=>t+1)`) triggers re-renders that read from the ref.

**Why:** Avoids the stale-closure cascade that comes from storing game state in React state.

## 49 total points
- Bot starts at `score=1` (bonus, no shape consumed)
- 48 shapes total exist across the match (`TOTAL_MATCH_SHAPES=48`)
- 15 on field at all times (`SHAPES_ON_FIELD=15`); as each is collected, a new one spawns until pool is exhausted
- `shapesSpawned` tracks how many have ever been placed; game ends when `shapesSpawned >= 48 && shapes.length === 0`
- Final: player.score + bot.score = up to 49

## Shape body badge rendering
Player's `collectedSegs[]` stores unique shape types with counts. Body badges rendered as **separate sibling Views** (not children of the opacity-dimmed body circle Views) to ensure full-opacity display regardless of body fade.

## boxShadow vs shadow* props
- `shadow*` (shadowColor/Opacity/Radius/Offset) — React Native native props; deprecated on React Native Web; valid TypeScript
- `boxShadow` CSS string — supported RN 0.76+; in TypeScript types; used for dynamic color glows on heads/shapes
- `textShadow` CSS string — NOT in RN TypeScript types (even on 0.81.5); use `textShadowColor/Offset/Radius` instead

## Bot AI behaviour
Bot chooses target each `BOT_AI_RETICK` ticks:
- `score <= player.score` → collect nearest shape only
- `score == player.score+1` → 20% chase player, 80% collect
- `score >= player.score+2` → 45% chase player, 55% collect
Wall avoidance (`botWallAvoid`) runs EVERY tick and overrides target angle when within `BOT_WALL_MARGIN=260px` of any wall.
