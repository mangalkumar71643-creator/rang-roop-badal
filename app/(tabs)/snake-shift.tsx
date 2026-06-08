import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dimensions,
  PanResponder,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CHARACTERS, GAME_COLORS } from '@/constants/gameConfig';
import { usePlayer } from '@/context/PlayerContext';

const { width: SW, height: SH } = Dimensions.get('window');

// ─── Arena ─────────────────────────────────────────────────────────────────
const ARENA_W = 4000;
const ARENA_H = 4000;
const START_X  = ARENA_W / 2;
const START_Y  = ARENA_H / 2;

// ─── Snake ─────────────────────────────────────────────────────────────────
const HEAD_R       = 15;
const BODY_R       = 11;
const SEG_GAP      = 22;   // target px between body segment centres
const NUM_SEGMENTS = 14;   // head + 13 body
const TRAIL_SEGS   = 7;    // how many segments show boost trail

// ─── Speed ─────────────────────────────────────────────────────────────────
const NORMAL_SPEED = 3.8;
const BOOST_SPEED  = 11.4; // exactly 3×
const SPEED_LERP   = 0.12;

// ─── Steering ──────────────────────────────────────────────────────────────
// Max radians the snake's heading changes per game tick.
// High enough to feel responsive, low enough for visible curves.
const MAX_TURN_RATE = 0.22;

// ─── Camera ────────────────────────────────────────────────────────────────
const CAM_LERP  = 0.10;  // lower = smoother lag
const CAM_AHEAD = 72;    // px ahead of head the camera targets

// ─── Arena decoration ──────────────────────────────────────────────────────
const GRID_SPACING = 100; // dot grid spacing (px)

const TICK_MS = 16; // ~60 fps

// ──────────────────────────────────────────────────────────────────────────
interface Vec2       { x: number; y: number }
type   GameStatus  = 'countdown' | 'playing' | 'paused' | 'dead';

interface Engine {
  status:      GameStatus;
  angle:       number; // current heading in radians (0=right, -π/2=up)
  targetAngle: number; // where we're turning toward
  path:        Vec2[]; // path[0] = head tip
  speed:       number;
  camX:        number;
  camY:        number;
  distance:    number;
  isBoost:     boolean;
}

// ─── Angle helpers ─────────────────────────────────────────────────────────

/** Shortest signed difference between two angles, clamped to [-π, π]. */
function angleDiff(from: number, to: number): number {
  let d = to - from;
  while (d >  Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Snap a swipe vector to the nearest 90° heading in radians. */
function swipeToAngle(dx: number, dy: number): number {
  const raw = Math.atan2(dy, dx);
  return Math.round(raw / (Math.PI / 2)) * (Math.PI / 2);
}

/** True when the requested heading is a near-180° reversal of current. */
function isReversal(current: number, requested: number): boolean {
  return Math.abs(angleDiff(current, requested)) > Math.PI * 0.75;
}

// ─── Initial state ─────────────────────────────────────────────────────────

function buildInitialPath(): Vec2[] {
  const count = (NUM_SEGMENTS + 4) * Math.ceil(SEG_GAP / NORMAL_SPEED) + 80;
  // Snake starts moving up (angle = -π/2), so older positions are below start.
  return Array.from({ length: count }, (_, i) => ({
    x: START_X,
    y: START_Y + i * NORMAL_SPEED,
  }));
}

function freshEngine(): Engine {
  const init = -Math.PI / 2; // pointing up
  return {
    status:      'countdown',
    angle:       init,
    targetAngle: init,
    path:        buildInitialPath(),
    speed:       NORMAL_SPEED,
    camX:        START_X,
    camY:        START_Y - CAM_AHEAD,
    distance:    0,
    isBoost:     false,
  };
}

// ─── Static arena decorations (computed once at module load) ───────────────

interface LightPool { x: number; y: number; r: number; color: string; opacity: number }
interface ZoneRing  { x: number; y: number; r: number }

const LIGHT_POOLS: LightPool[] = (() => {
  const colors = ['#5E5CE6', '#00D4FF', '#34C759', '#FF375F', '#FFD700', '#BF5AF2'];
  const pts: [number, number][] = [
    [500, 500], [1400, 350], [2000, 700], [2800, 300], [3500, 600],
    [700, 1300], [1600, 1100], [2500, 900], [3400, 1300],
    [350, 2000], [1200, 2500], [2000, 2000], [3000, 2300], [3600, 1800],
    [550, 2900], [1800, 3100], [2600, 2800], [3400, 3100],
    [400, 3500], [1500, 3700], [2200, 3400], [3100, 3600], [3600, 3300],
  ];
  return pts.map(([x, y], i) => ({
    x, y,
    r: 200 + (i % 5) * 60,
    color:   colors[i % colors.length],
    opacity: 0.035 + (i % 4) * 0.015,
  }));
})();

const ZONE_RINGS: ZoneRing[] = [
  { x: 1000, y: 1000, r: 280 },
  { x: 3000, y: 1000, r: 240 },
  { x: 2000, y: 2000, r: 380 },
  { x: 1000, y: 3000, r: 260 },
  { x: 3000, y: 3000, r: 300 },
  { x: 500,  y: 2000, r: 180 },
  { x: 3500, y: 2000, r: 200 },
  { x: 2000, y: 500,  r: 220 },
  { x: 2000, y: 3500, r: 220 },
];

// ──────────────────────────────────────────────────────────────────────────
export default function SnakeShiftScreen() {
  const insets   = useSafeAreaInsets();
  const { playerData } = usePlayer();
  const character  = CHARACTERS.find((c) => c.id === playerData.selectedCharacter) ?? CHARACTERS[0];
  const snakeColor = GAME_COLORS[character.defaultColor];

  const [tick,      setTick]      = useState(0);
  const [countdown, setCountdown] = useState(3);
  const [isPaused,  setIsPaused]  = useState(false);

  const engRef          = useRef<Engine>(freshEngine());
  const gameLoopRef     = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownRef    = useRef<ReturnType<typeof setInterval> | null>(null);
  const isPressingRef   = useRef(false);
  const swipingRef      = useRef(false);
  const holdTimerRef    = useRef<ReturnType<typeof setTimeout> | null>(null);

  const forceRender = useCallback(() => setTick((t) => t + 1), []);

  // ─── Loop control ────────────────────────────────────────────────────────
  const stopLoop = useCallback(() => {
    if (gameLoopRef.current) {
      clearInterval(gameLoopRef.current);
      gameLoopRef.current = null;
    }
  }, []);

  // ─── Core game tick ──────────────────────────────────────────────────────
  const gameTick = useCallback(() => {
    const eng = engRef.current;
    if (eng.status !== 'playing') return;

    // 1. Smooth speed transition
    const targetSpeed = eng.isBoost ? BOOST_SPEED : NORMAL_SPEED;
    eng.speed += (targetSpeed - eng.speed) * SPEED_LERP;

    // 2. Smooth angle turn (creates soft curves)
    const diff = angleDiff(eng.angle, eng.targetAngle);
    const turn = Math.min(Math.abs(diff), MAX_TURN_RATE) * Math.sign(diff);
    eng.angle += turn;

    // 3. Advance head position
    const head = eng.path[0];
    const cosA = Math.cos(eng.angle);
    const sinA = Math.sin(eng.angle);
    const newHead: Vec2 = {
      x: head.x + cosA * eng.speed,
      y: head.y + sinA * eng.speed,
    };

    // 4. Wall collision
    if (
      newHead.x < HEAD_R          || newHead.x > ARENA_W - HEAD_R ||
      newHead.y < HEAD_R          || newHead.y > ARENA_H - HEAD_R
    ) {
      eng.status = 'dead';
      stopLoop();
      forceRender();
      return;
    }

    // 5. Prepend head to path, trim old tail
    eng.path.unshift(newHead);
    const segStep = Math.max(1, Math.round(SEG_GAP / eng.speed));
    const needed  = (NUM_SEGMENTS + 4) * segStep + 30;
    if (eng.path.length > needed) eng.path.length = needed;

    // 6. Camera — smooth follow with look-ahead in movement direction
    const camTargetX = newHead.x + cosA * CAM_AHEAD;
    const camTargetY = newHead.y + sinA * CAM_AHEAD;
    eng.camX += (camTargetX - eng.camX) * CAM_LERP;
    eng.camY += (camTargetY - eng.camY) * CAM_LERP;

    eng.distance += eng.speed / 60;
    forceRender();
  }, [stopLoop, forceRender]);

  const startGame = useCallback(() => {
    engRef.current.status = 'playing';
    gameLoopRef.current   = setInterval(gameTick, TICK_MS);
  }, [gameTick]);

  // ─── Steer snake (instant, no reversal) ──────────────────────────────────
  const steer = useCallback((newAngle: number) => {
    const eng = engRef.current;
    if (eng.status !== 'playing') return;
    if (isReversal(eng.angle, newAngle)) return;
    eng.targetAngle = newAngle;
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  // ─── Pan responder ───────────────────────────────────────────────────────
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => engRef.current.status === 'playing',
        onMoveShouldSetPanResponder:  () => engRef.current.status === 'playing',

        onPanResponderGrant: () => {
          isPressingRef.current = true;
          swipingRef.current    = false;
          if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
          // Boost activates after 200 ms of stillness
          holdTimerRef.current = setTimeout(() => {
            if (!swipingRef.current && isPressingRef.current) {
              engRef.current.isBoost = true;
              forceRender();
            }
          }, 200);
        },

        onPanResponderMove: (_, gs) => {
          // Trigger turn as soon as the finger moves beyond threshold —
          // never wait for release, so steering feels instant.
          if (!swipingRef.current && (Math.abs(gs.dx) > 8 || Math.abs(gs.dy) > 8)) {
            swipingRef.current = true;
            if (holdTimerRef.current) {
              clearTimeout(holdTimerRef.current);
              holdTimerRef.current = null;
            }
            engRef.current.isBoost = false;
            steer(swipeToAngle(gs.dx, gs.dy));
          }
        },

        onPanResponderRelease: () => {
          isPressingRef.current = false;
          engRef.current.isBoost = false;
          if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
          }
        },

        onPanResponderTerminate: () => {
          isPressingRef.current = false;
          engRef.current.isBoost = false;
          if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
          }
        },
      }),
    [steer, forceRender],
  );

  // ─── Countdown on mount ──────────────────────────────────────────────────
  useEffect(() => {
    let count = 3;
    setCountdown(count);
    countdownRef.current = setInterval(() => {
      count--;
      if (count <= 0) {
        clearInterval(countdownRef.current!);
        setCountdown(0);
        startGame();
      } else {
        setCountdown(count);
      }
    }, 1000);
    return () => {
      if (countdownRef.current) clearInterval(countdownRef.current);
      stopLoop();
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    };
  }, []);

  // ─── Pause / resume ──────────────────────────────────────────────────────
  const togglePause = useCallback(() => {
    const eng = engRef.current;
    if (eng.status === 'playing') {
      eng.status = 'paused';
      stopLoop();
      setIsPaused(true);
    } else if (eng.status === 'paused') {
      eng.status = 'playing';
      gameLoopRef.current = setInterval(gameTick, TICK_MS);
      setIsPaused(false);
    }
  }, [gameTick, stopLoop]);

  // ─── Restart ─────────────────────────────────────────────────────────────
  const restart = useCallback(() => {
    stopLoop();
    if (countdownRef.current) { clearInterval(countdownRef.current); countdownRef.current = null; }
    engRef.current = freshEngine();
    setIsPaused(false);
    let count = 3;
    setCountdown(count);
    countdownRef.current = setInterval(() => {
      count--;
      if (count <= 0) {
        clearInterval(countdownRef.current!);
        setCountdown(0);
        startGame();
      } else {
        setCountdown(count);
      }
    }, 1000);
  }, [stopLoop, startGame]);

  const goHome = useCallback(() => {
    stopLoop();
    router.replace('/menu');
  }, [stopLoop]);

  // ─── Render ──────────────────────────────────────────────────────────────
  const eng        = engRef.current;
  const translateX = SW / 2 - eng.camX;
  const translateY = SH / 2 - eng.camY;
  const isBoost    = eng.isBoost;
  const headGlow   = isBoost ? '#FFD700' : snakeColor;
  const distanceM  = Math.floor(eng.distance);

  // Viewport bounds for efficient culling of decorations
  const vLeft   = eng.camX - SW / 2 - GRID_SPACING * 2;
  const vTop    = eng.camY - SH / 2 - GRID_SPACING * 2;
  const vRight  = eng.camX + SW / 2 + GRID_SPACING * 2;
  const vBottom = eng.camY + SH / 2 + GRID_SPACING * 2;

  // Body segment positions sampled from path
  const segStep  = Math.max(1, Math.round(SEG_GAP / Math.max(eng.speed, NORMAL_SPEED)));
  const segments: Vec2[] = [];
  for (let i = 0; i < NUM_SEGMENTS; i++) {
    const idx = i === 0 ? 0 : i * segStep;
    const pos = eng.path[Math.min(idx, eng.path.length - 1)];
    if (pos) segments.push(pos);
  }

  // Viewport-culled dot grid (only render visible dots — ~50-70 per frame)
  const gStartX = Math.max(0, Math.floor(vLeft  / GRID_SPACING)) * GRID_SPACING;
  const gStartY = Math.max(0, Math.floor(vTop   / GRID_SPACING)) * GRID_SPACING;
  const gridDots: Vec2[] = [];
  for (let gx = gStartX; gx <= Math.min(ARENA_W, vRight);  gx += GRID_SPACING) {
    for (let gy = gStartY; gy <= Math.min(ARENA_H, vBottom); gy += GRID_SPACING) {
      gridDots.push({ x: gx, y: gy });
    }
  }

  // Viewport-culled light pools and zone rings
  const visiblePools = LIGHT_POOLS.filter(
    (p) => p.x + p.r > vLeft && p.x - p.r < vRight && p.y + p.r > vTop && p.y - p.r < vBottom,
  );
  const visibleRings = ZONE_RINGS.filter(
    (r) => r.x + r.r > vLeft && r.x - r.r < vRight && r.y + r.r > vTop && r.y - r.r < vBottom,
  );

  return (
    <View style={styles.root}>
      {/* Deep space background */}
      <LinearGradient
        colors={['#050512', '#06061A', '#050512']}
        style={StyleSheet.absoluteFill}
      />

      {/* Boost screen-edge vignette */}
      {isBoost && <View style={styles.boostVignette} pointerEvents="none" />}

      {/* Full-screen gesture capture (behind arena) */}
      <View style={StyleSheet.absoluteFill} {...panResponder.panHandlers} />

      {/* ── Arena ── */}
      <View
        pointerEvents="none"
        style={[styles.arena, { transform: [{ translateX }, { translateY }] }]}
      >
        {/* ── Ambient light pools ── */}
        {visiblePools.map((pool, i) => (
          <View
            key={`lp${i}`}
            style={{
              position: 'absolute',
              left:         pool.x - pool.r,
              top:          pool.y - pool.r,
              width:        pool.r * 2,
              height:       pool.r * 2,
              borderRadius: pool.r,
              backgroundColor: pool.color,
              opacity:      pool.opacity,
            }}
          />
        ))}

        {/* ── Zone rings (ground landmarks) ── */}
        {visibleRings.map((ring, i) => (
          <View
            key={`zr${i}`}
            style={{
              position: 'absolute',
              left:         ring.x - ring.r,
              top:          ring.y - ring.r,
              width:        ring.r * 2,
              height:       ring.r * 2,
              borderRadius: ring.r,
              borderWidth:  1,
              borderColor:  'rgba(94,92,230,0.09)',
              backgroundColor: 'transparent',
            }}
          />
        ))}

        {/* ── Dot grid ── */}
        {gridDots.map((dot, i) => (
          <View
            key={`g${i}`}
            style={{
              position: 'absolute',
              left:         dot.x - 1,
              top:          dot.y - 1,
              width:        2,
              height:       2,
              borderRadius: 1,
              backgroundColor: 'rgba(94,92,230,0.16)',
            }}
          />
        ))}

        {/* ── Arena border — outer glow ── */}
        <View style={styles.arenaBorderOuter} />
        {/* ── Arena border — crisp inner line ── */}
        <View style={styles.arenaBorderInner} />

        {/* ── Corner accent marks ── */}
        <View style={[styles.corner, { top: 20, left: 20 }]} />
        <View style={[styles.corner, { top: 20, right: 20 }]} />
        <View style={[styles.corner, { bottom: 20, left: 20 }]} />
        <View style={[styles.corner, { bottom: 20, right: 20 }]} />

        {/* ── Boost trail (rendered below body so body draws on top) ── */}
        {isBoost &&
          Array.from({ length: TRAIL_SEGS }, (_, i) => {
            const seg = segments[i + 1];
            if (!seg) return null;
            const r = BODY_R * (2.2 - i * 0.22);
            return (
              <View
                key={`tr${i}`}
                style={{
                  position: 'absolute',
                  left:         seg.x - r,
                  top:          seg.y - r,
                  width:        r * 2,
                  height:       r * 2,
                  borderRadius: r,
                  backgroundColor: '#FFD700',
                  opacity:      Math.max(0, 0.22 - i * 0.028),
                }}
              />
            );
          })}

        {/* ── Body segments — rendered tail-first so head is on top ── */}
        {Array.from({ length: NUM_SEGMENTS - 1 }, (_, i) => {
          // i=0 → tail (segIdx = N-1), i=N-2 → body1 nearest head (segIdx = 1)
          const segIdx = NUM_SEGMENTS - 1 - i;
          const seg    = segments[segIdx];
          if (!seg) return null;
          // progress: 0 = near head (segIdx=1), 1 = tail (segIdx=N-1)
          const t       = (segIdx - 1) / (NUM_SEGMENTS - 2);
          const alpha   = 0.92 - t * 0.60;
          const r       = BODY_R * (1.0 - t * 0.30);
          return (
            <View
              key={`b${segIdx}`}
              style={{
                position: 'absolute',
                left:         seg.x - r,
                top:          seg.y - r,
                width:        r * 2,
                height:       r * 2,
                borderRadius: r,
                backgroundColor: snakeColor,
                opacity:      isBoost ? alpha * 0.70 : alpha,
              }}
            />
          );
        })}

        {/* ── Head ── */}
        {segments[0] && (() => {
          const h = segments[0];
          return (
            <>
              {/* Outer glow halo */}
              <View style={{
                position: 'absolute',
                left:         h.x - HEAD_R * 2.2,
                top:          h.y - HEAD_R * 2.2,
                width:        HEAD_R * 4.4,
                height:       HEAD_R * 4.4,
                borderRadius: HEAD_R * 2.2,
                backgroundColor: headGlow,
                opacity: isBoost ? 0.28 : 0.12,
              }} />
              {/* Mid glow */}
              <View style={{
                position: 'absolute',
                left:         h.x - HEAD_R * 1.45,
                top:          h.y - HEAD_R * 1.45,
                width:        HEAD_R * 2.9,
                height:       HEAD_R * 2.9,
                borderRadius: HEAD_R * 1.45,
                backgroundColor: headGlow,
                opacity: isBoost ? 0.20 : 0.09,
              }} />
              {/* Head circle */}
              <View style={[styles.head, {
                left:            h.x - HEAD_R,
                top:             h.y - HEAD_R,
                width:           HEAD_R * 2,
                height:          HEAD_R * 2,
                borderRadius:    HEAD_R,
                backgroundColor: headGlow,
                shadowColor:     headGlow,
                borderColor:     isBoost ? '#FFFFFF' : 'rgba(255,255,255,0.45)',
              }]} />
            </>
          );
        })()}
      </View>

      {/* ── HUD ── */}
      <View style={[styles.hud, { paddingTop: insets.top + 6 }]}>
        <TouchableOpacity
          style={styles.hudBtn}
          onPress={togglePause}
          hitSlop={{ top: 10, left: 10, right: 10, bottom: 10 }}
        >
          <Ionicons name={isPaused ? 'play' : 'pause'} size={16} color="rgba(255,255,255,0.55)" />
        </TouchableOpacity>

        <View style={styles.hudCenter}>
          <Text style={styles.modeLabel}>SNAKE SHIFT</Text>
          {eng.status !== 'countdown' && (
            <Text style={styles.distText}>{distanceM}m</Text>
          )}
        </View>

        <TouchableOpacity
          style={styles.hudBtn}
          onPress={goHome}
          hitSlop={{ top: 10, left: 10, right: 10, bottom: 10 }}
        >
          <Ionicons name="home-outline" size={16} color="rgba(255,255,255,0.55)" />
        </TouchableOpacity>
      </View>

      {/* ── Boost badge ── */}
      {isBoost && (
        <View style={[styles.boostBadge, { bottom: insets.bottom + 52 }]}>
          <Text style={styles.boostText}>⚡ BOOST</Text>
        </View>
      )}

      {/* ── Swipe hint (first 4 m) ── */}
      {eng.status === 'playing' && distanceM < 4 && !isBoost && (
        <View style={[styles.hintWrap, { bottom: insets.bottom + 52 }]}>
          <Text style={styles.hintText}>SWIPE TO TURN  ·  HOLD FOR BOOST</Text>
        </View>
      )}

      {/* ── Countdown overlay ── */}
      {countdown > 0 && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.countdownNum}>{countdown}</Text>
          <Text style={styles.countdownSub}>GET READY</Text>
        </View>
      )}

      {/* ── Pause overlay ── */}
      {isPaused && (
        <View style={[StyleSheet.absoluteFill, styles.dimOverlay]}>
          <Text style={styles.overlayTitle}>PAUSED</Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={togglePause}>
            <Ionicons name="play" size={20} color="#FFFFFF" />
            <Text style={styles.primaryBtnText}>RESUME</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={goHome}>
            <Ionicons name="home-outline" size={18} color="#FFFFFF" />
            <Text style={styles.secondaryBtnText}>MAIN MENU</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ── Dead overlay ── */}
      {eng.status === 'dead' && (
        <View style={[StyleSheet.absoluteFill, styles.dimOverlay]}>
          <Text style={[styles.overlayTitle, styles.deadTitle]}>GAME OVER</Text>
          <Text style={styles.deadSub}>{distanceM} m travelled</Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={restart}>
            <Ionicons name="refresh" size={20} color="#FFFFFF" />
            <Text style={styles.primaryBtnText}>TRY AGAIN</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={goHome}>
            <Ionicons name="home-outline" size={18} color="#FFFFFF" />
            <Text style={styles.secondaryBtnText}>MAIN MENU</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

// ─── Styles ─────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#050512',
    overflow: 'hidden',
  },

  // ── Arena ──
  arena: {
    position: 'absolute',
    width:  ARENA_W,
    height: ARENA_H,
    left: 0,
    top:  0,
    backgroundColor: '#06061C',
  },
  arenaBorderOuter: {
    position: 'absolute',
    inset:       0,
    borderWidth: 8,
    borderColor: 'rgba(94,92,230,0.06)',
    borderRadius: 2,
  },
  arenaBorderInner: {
    position: 'absolute',
    inset:       5,
    borderWidth: 1.5,
    borderColor: 'rgba(94,92,230,0.22)',
    borderRadius: 2,
  },
  corner: {
    position:    'absolute',
    width:       22,
    height:      22,
    borderWidth: 2.5,
    borderColor: 'rgba(94,92,230,0.50)',
    borderRadius: 4,
  },

  // ── Head ──
  head: {
    position:    'absolute',
    borderWidth: 2,
    shadowOffset:  { width: 0, height: 0 },
    shadowOpacity: 1,
    shadowRadius:  16,
    elevation:     16,
  },

  // ── HUD ──
  hud: {
    position: 'absolute',
    top: 0, left: 0, right: 0,
    flexDirection:  'row',
    alignItems:     'center',
    paddingHorizontal: 16,
    paddingBottom:  10,
    zIndex: 20,
  },
  hudBtn: {
    width:           36,
    height:          36,
    borderRadius:    10,
    backgroundColor: 'rgba(255,255,255,0.07)',
    alignItems:      'center',
    justifyContent:  'center',
    borderWidth:     1,
    borderColor:     'rgba(255,255,255,0.08)',
  },
  hudCenter: {
    flex:       1,
    alignItems: 'center',
  },
  modeLabel: {
    fontSize:    10,
    fontFamily:  'Inter_700Bold',
    color:       '#5E5CE6',
    letterSpacing: 3,
  },
  distText: {
    fontSize:   26,
    fontFamily: 'Inter_700Bold',
    color:      '#FFFFFF',
    marginTop:  2,
  },

  // ── Boost vignette (screen-edge glow when boosting) ──
  boostVignette: {
    ...StyleSheet.absoluteFillObject,
    borderWidth: 18,
    borderColor: 'rgba(255,215,0,0.12)',
    borderRadius: 0,
    zIndex: 5,
  },

  // ── Boost badge ──
  boostBadge: {
    position:        'absolute',
    alignSelf:       'center',
    backgroundColor: 'rgba(255,215,0,0.10)',
    borderRadius:    24,
    paddingHorizontal: 22,
    paddingVertical: 8,
    borderWidth:     1,
    borderColor:     'rgba(255,215,0,0.32)',
    zIndex: 20,
  },
  boostText: {
    fontSize:   13,
    fontFamily: 'Inter_700Bold',
    color:      '#FFD700',
    letterSpacing: 2,
  },

  // ── Hint ──
  hintWrap: {
    position:  'absolute',
    alignSelf: 'center',
    zIndex:    20,
  },
  hintText: {
    fontSize:   10,
    fontFamily: 'Inter_500Medium',
    color:      'rgba(255,255,255,0.25)',
    letterSpacing: 1.5,
  },

  // ── Overlays ──
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems:      'center',
    justifyContent:  'center',
    backgroundColor: 'rgba(5,5,18,0.72)',
    zIndex: 30,
  },
  dimOverlay: {
    backgroundColor: 'rgba(5,5,18,0.92)',
    alignItems:      'center',
    justifyContent:  'center',
    gap:    14,
    zIndex: 50,
  },
  countdownNum: {
    fontSize:   96,
    fontFamily: 'Inter_700Bold',
    color:      '#FFFFFF',
    textShadowColor:  '#5E5CE6',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 32,
  },
  countdownSub: {
    fontSize:   14,
    fontFamily: 'Inter_500Medium',
    color:      '#5555AA',
    letterSpacing: 4,
    marginTop:  8,
  },
  overlayTitle: {
    fontSize:   34,
    fontFamily: 'Inter_700Bold',
    color:      '#FFFFFF',
    letterSpacing: 5,
    marginBottom: 6,
  },
  deadTitle: {
    color:        '#FF2D78',
    letterSpacing: 3,
  },
  deadSub: {
    fontSize:   16,
    fontFamily: 'Inter_400Regular',
    color:      'rgba(255,255,255,0.5)',
    marginBottom: 6,
  },
  primaryBtn: {
    flexDirection:   'row',
    alignItems:      'center',
    gap:             10,
    backgroundColor: '#5E5CE6',
    borderRadius:    16,
    paddingHorizontal: 36,
    paddingVertical: 14,
  },
  primaryBtnText: {
    fontSize:   16,
    fontFamily: 'Inter_700Bold',
    color:      '#FFFFFF',
    letterSpacing: 1,
  },
  secondaryBtn: {
    flexDirection:   'row',
    alignItems:      'center',
    gap:             8,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius:    16,
    paddingHorizontal: 36,
    paddingVertical: 14,
    borderWidth:     1,
    borderColor:     'rgba(255,255,255,0.12)',
  },
  secondaryBtnText: {
    fontSize:   15,
    fontFamily: 'Inter_600SemiBold',
    color:      '#FFFFFF',
    letterSpacing: 0.5,
  },
});
