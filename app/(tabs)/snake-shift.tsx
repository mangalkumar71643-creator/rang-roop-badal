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

// ─── Arena ────────────────────────────────────────────────────────────────────
const ARENA_W = 4000;
const ARENA_H = 4000;
const START_X = ARENA_W / 2;
const START_Y = ARENA_H / 2;

// ─── Snake ────────────────────────────────────────────────────────────────────
const HEAD_RADIUS = 15;
const BODY_RADIUS = 10;
const SEGMENT_GAP = 18;   // target px between body segment centers
const NUM_SEGMENTS = 8;   // head + 7 body segments

// ─── Speed ────────────────────────────────────────────────────────────────────
const NORMAL_SPEED = 4;
const BOOST_SPEED = 12;
const SPEED_LERP = 0.15;  // smooth acceleration coefficient

// ─── Camera ───────────────────────────────────────────────────────────────────
const CAM_LERP = 0.09;    // smoothing (lower = more cinematic lag)
const CAM_AHEAD = 55;     // px ahead of head the camera looks

// ─── Tick ─────────────────────────────────────────────────────────────────────
const TICK_MS = 16;

type Direction = 'up' | 'down' | 'left' | 'right';
type GameStatus = 'countdown' | 'playing' | 'paused' | 'dead';
interface Vec2 { x: number; y: number }

interface Engine {
  status: GameStatus;
  direction: Direction;
  path: Vec2[];       // path[0] = head, path[n] = n ticks ago
  speed: number;
  camX: number;
  camY: number;
  distance: number;
  isBoost: boolean;
}

function opposite(d: Direction): Direction {
  if (d === 'up') return 'down';
  if (d === 'down') return 'up';
  if (d === 'left') return 'right';
  return 'left';
}

// Build the snake's historical path so it appears fully formed from frame 1.
// Snake starts at center moving 'up', so older positions are below.
function buildInitialPath(): Vec2[] {
  const totalPoints = NUM_SEGMENTS * Math.ceil(SEGMENT_GAP / NORMAL_SPEED) + 60;
  const path: Vec2[] = [];
  for (let i = 0; i < totalPoints; i++) {
    path.push({ x: START_X, y: START_Y + i * NORMAL_SPEED });
  }
  return path;
}

function freshEngine(): Engine {
  return {
    status: 'countdown',
    direction: 'up',
    path: buildInitialPath(),
    speed: NORMAL_SPEED,
    camX: START_X,
    camY: START_Y - CAM_AHEAD,
    distance: 0,
    isBoost: false,
  };
}

export default function SnakeShiftScreen() {
  const insets = useSafeAreaInsets();
  const { playerData } = usePlayer();
  const character = CHARACTERS.find((c) => c.id === playerData.selectedCharacter) ?? CHARACTERS[0];
  const snakeColor = GAME_COLORS[character.defaultColor];

  const [tick, setTick] = useState(0);
  const [countdown, setCountdown] = useState(3);
  const [isPaused, setIsPaused] = useState(false);

  const engRef = useRef<Engine>(freshEngine());
  const gameLoopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const forceRender = useCallback(() => setTick((t) => t + 1), []);

  // ─── Stop loop ───────────────────────────────────────────────────────────────
  const stopLoop = useCallback(() => {
    if (gameLoopRef.current) { clearInterval(gameLoopRef.current); gameLoopRef.current = null; }
  }, []);

  // ─── Game tick ───────────────────────────────────────────────────────────────
  const gameTick = useCallback(() => {
    const eng = engRef.current;
    if (eng.status !== 'playing') return;

    // Smooth speed transition
    const targetSpeed = eng.isBoost ? BOOST_SPEED : NORMAL_SPEED;
    eng.speed += (targetSpeed - eng.speed) * SPEED_LERP;

    // Move head one step in current direction
    const head = eng.path[0];
    const dx = eng.direction === 'right' ? 1 : eng.direction === 'left' ? -1 : 0;
    const dy = eng.direction === 'down' ? 1 : eng.direction === 'up' ? -1 : 0;
    const newHead: Vec2 = {
      x: head.x + dx * eng.speed,
      y: head.y + dy * eng.speed,
    };

    // Wall collision → death
    if (
      newHead.x < HEAD_RADIUS || newHead.x > ARENA_W - HEAD_RADIUS ||
      newHead.y < HEAD_RADIUS || newHead.y > ARENA_H - HEAD_RADIUS
    ) {
      eng.status = 'dead';
      stopLoop();
      forceRender();
      return;
    }

    // Prepend new head to path, trim to required length
    eng.path.unshift(newHead);
    const segStep = Math.max(1, Math.round(SEGMENT_GAP / eng.speed));
    const needed = (NUM_SEGMENTS + 2) * segStep + 20;
    if (eng.path.length > needed) eng.path.length = needed;

    // Camera: smooth follow with lead offset + slight upward bias for cinematic feel
    const camTargetX = newHead.x + dx * CAM_AHEAD;
    const camTargetY = newHead.y + dy * CAM_AHEAD;
    eng.camX += (camTargetX - eng.camX) * CAM_LERP;
    eng.camY += (camTargetY - eng.camY) * CAM_LERP;

    eng.distance += eng.speed / 60;

    forceRender();
  }, [stopLoop, forceRender]);

  // ─── Start game loop ─────────────────────────────────────────────────────────
  const startGame = useCallback(() => {
    engRef.current.status = 'playing';
    gameLoopRef.current = setInterval(gameTick, TICK_MS);
  }, [gameTick]);

  // ─── Change direction (no 180° reversal) ─────────────────────────────────────
  const changeDirection = useCallback((newDir: Direction) => {
    const eng = engRef.current;
    if (eng.status !== 'playing') return;
    if (newDir === opposite(eng.direction)) return;
    eng.direction = newDir;
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  // ─── Gesture tracking ────────────────────────────────────────────────────────
  const isPressingRef = useRef(false);
  const swipingRef = useRef(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => engRef.current.status === 'playing',
        onMoveShouldSetPanResponder: () => engRef.current.status === 'playing',

        onPanResponderGrant: (_, gs) => {
          isPressingRef.current = true;
          swipingRef.current = false;
          // Activate boost after 200ms of no significant swipe movement
          if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
          holdTimerRef.current = setTimeout(() => {
            if (!swipingRef.current && isPressingRef.current) {
              engRef.current.isBoost = true;
              forceRender();
            }
          }, 200);
        },

        onPanResponderMove: (_, gs) => {
          if (!swipingRef.current && (Math.abs(gs.dx) > 10 || Math.abs(gs.dy) > 10)) {
            swipingRef.current = true;
            if (holdTimerRef.current) { clearTimeout(holdTimerRef.current); holdTimerRef.current = null; }
            engRef.current.isBoost = false;
          }
        },

        onPanResponderRelease: (_, gs) => {
          isPressingRef.current = false;
          engRef.current.isBoost = false;
          if (holdTimerRef.current) { clearTimeout(holdTimerRef.current); holdTimerRef.current = null; }

          if (swipingRef.current) {
            const adx = Math.abs(gs.dx);
            const ady = Math.abs(gs.dy);
            if (adx > ady) {
              changeDirection(gs.dx > 0 ? 'right' : 'left');
            } else {
              changeDirection(gs.dy > 0 ? 'down' : 'up');
            }
          }
        },

        onPanResponderTerminate: () => {
          isPressingRef.current = false;
          engRef.current.isBoost = false;
          if (holdTimerRef.current) { clearTimeout(holdTimerRef.current); holdTimerRef.current = null; }
        },
      }),
    [changeDirection, forceRender],
  );

  // ─── Countdown on mount ──────────────────────────────────────────────────────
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

  // ─── Pause / resume ──────────────────────────────────────────────────────────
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

  // ─── Restart ─────────────────────────────────────────────────────────────────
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

  // ─── Render ──────────────────────────────────────────────────────────────────
  const eng = engRef.current;

  // Camera transform: shift arena so camX/camY maps to screen center
  const translateX = SW / 2 - eng.camX;
  const translateY = SH / 2 - eng.camY;

  // Compute body segment positions from path using dynamic step
  const segStep = Math.max(1, Math.round(SEGMENT_GAP / Math.max(eng.speed, NORMAL_SPEED)));
  const segments: Vec2[] = [];
  for (let i = 0; i < NUM_SEGMENTS; i++) {
    const pathIdx = i === 0 ? 0 : i * segStep;
    const pos = eng.path[Math.min(pathIdx, eng.path.length - 1)];
    if (pos) segments.push(pos);
  }

  const isBoost = eng.isBoost;
  const headGlowColor = isBoost ? '#FFD700' : snakeColor;
  const distanceM = Math.floor(eng.distance);

  return (
    <View style={styles.root}>
      {/* Full-screen dark space background */}
      <LinearGradient
        colors={['#050512', '#07071A', '#050512']}
        style={StyleSheet.absoluteFill}
      />

      {/* Gesture capture layer (behind arena so it intercepts all touches) */}
      <View style={StyleSheet.absoluteFill} {...panResponder.panHandlers} />

      {/* ── Arena ── */}
      <View
        pointerEvents="none"
        style={[styles.arena, { transform: [{ translateX }, { translateY }] }]}
      >
        {/* Soft arena border */}
        <View style={styles.arenaBorder} />

        {/* Corner accent marks */}
        <View style={[styles.cornerMark, { top: 12, left: 12 }]} />
        <View style={[styles.cornerMark, { top: 12, right: 12 }]} />
        <View style={[styles.cornerMark, { bottom: 12, left: 12 }]} />
        <View style={[styles.cornerMark, { bottom: 12, right: 12 }]} />

        {/* ── Body segments (rendered tail-first so head draws last / on top) ── */}
        {segments.slice(1).map((seg, ri) => {
          // ri=0 → body1 (just behind head), ri=N-2 → tail
          const alpha = 0.85 - (ri / (NUM_SEGMENTS - 1)) * 0.55;
          const r = BODY_RADIUS * (1 - (ri / NUM_SEGMENTS) * 0.28);
          return (
            <View
              key={`b${ri}`}
              style={[
                styles.segment,
                {
                  left: seg.x - r,
                  top: seg.y - r,
                  width: r * 2,
                  height: r * 2,
                  borderRadius: r,
                  backgroundColor: snakeColor,
                  opacity: isBoost ? alpha * 0.65 : alpha,
                },
              ]}
            />
          );
        })}

        {/* ── Boost trail (golden afterglow behind first body segments) ── */}
        {isBoost &&
          segments.slice(1, 5).map((seg, i) => {
            const r = BODY_RADIUS * (1.6 - i * 0.25);
            return (
              <View
                key={`tr${i}`}
                style={[
                  styles.segment,
                  {
                    left: seg.x - r,
                    top: seg.y - r,
                    width: r * 2,
                    height: r * 2,
                    borderRadius: r,
                    backgroundColor: '#FFD700',
                    opacity: 0.18 - i * 0.03,
                  },
                ]}
              />
            );
          })}

        {/* ── Head ── */}
        {segments[0] && (
          <>
            {/* Outer glow ring */}
            <View
              style={[
                styles.segment,
                {
                  left: segments[0].x - HEAD_RADIUS * 1.7,
                  top: segments[0].y - HEAD_RADIUS * 1.7,
                  width: HEAD_RADIUS * 3.4,
                  height: HEAD_RADIUS * 3.4,
                  borderRadius: HEAD_RADIUS * 1.7,
                  backgroundColor: headGlowColor,
                  opacity: isBoost ? 0.28 : 0.15,
                },
              ]}
            />
            {/* Head circle */}
            <View
              style={[
                styles.head,
                {
                  left: segments[0].x - HEAD_RADIUS,
                  top: segments[0].y - HEAD_RADIUS,
                  width: HEAD_RADIUS * 2,
                  height: HEAD_RADIUS * 2,
                  borderRadius: HEAD_RADIUS,
                  backgroundColor: headGlowColor,
                  shadowColor: headGlowColor,
                  borderColor: isBoost ? '#FFFFFF' : 'rgba(255,255,255,0.35)',
                },
              ]}
            />
          </>
        )}
      </View>

      {/* ── HUD ── */}
      <View style={[styles.hud, { paddingTop: insets.top + 6 }]}>
        <TouchableOpacity
          style={styles.hudBtn}
          onPress={togglePause}
          hitSlop={{ top: 10, left: 10, right: 10, bottom: 10 }}
        >
          <Ionicons
            name={isPaused ? 'play' : 'pause'}
            size={16}
            color="rgba(255,255,255,0.55)"
          />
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

      {/* ── Boost indicator ── */}
      {isBoost && (
        <View style={[styles.boostBadge, { bottom: insets.bottom + 48 }]}>
          <Text style={styles.boostText}>⚡ BOOST</Text>
        </View>
      )}

      {/* ── Swipe hint (first 4m) ── */}
      {eng.status === 'playing' && distanceM < 4 && !isBoost && (
        <View style={[styles.hintWrap, { bottom: insets.bottom + 48 }]}>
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

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#050512',
    overflow: 'hidden',
  },

  // ── Arena ──
  arena: {
    position: 'absolute',
    width: ARENA_W,
    height: ARENA_H,
    left: 0,
    top: 0,
    backgroundColor: '#07071C',
  },
  arenaBorder: {
    position: 'absolute',
    inset: 3,
    borderWidth: 1.5,
    borderColor: 'rgba(94,92,230,0.2)',
    borderRadius: 6,
  },
  cornerMark: {
    position: 'absolute',
    width: 20,
    height: 20,
    borderColor: 'rgba(94,92,230,0.4)',
    borderWidth: 2,
    borderRadius: 3,
  },
  segment: {
    position: 'absolute',
  },
  head: {
    position: 'absolute',
    borderWidth: 2,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 1,
    shadowRadius: 14,
    elevation: 14,
  },

  // ── HUD ──
  hud: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 10,
    zIndex: 20,
  },
  hudBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.07)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  hudCenter: {
    flex: 1,
    alignItems: 'center',
  },
  modeLabel: {
    fontSize: 10,
    fontFamily: 'Inter_700Bold',
    color: '#5E5CE6',
    letterSpacing: 3,
  },
  distText: {
    fontSize: 26,
    fontFamily: 'Inter_700Bold',
    color: '#FFFFFF',
    marginTop: 2,
  },

  // ── Boost badge ──
  boostBadge: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: 'rgba(255,215,0,0.12)',
    borderRadius: 24,
    paddingHorizontal: 22,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: 'rgba(255,215,0,0.35)',
  },
  boostText: {
    fontSize: 13,
    fontFamily: 'Inter_700Bold',
    color: '#FFD700',
    letterSpacing: 2,
  },

  // ── Hint ──
  hintWrap: {
    position: 'absolute',
    alignSelf: 'center',
  },
  hintText: {
    fontSize: 10,
    fontFamily: 'Inter_500Medium',
    color: 'rgba(255,255,255,0.25)',
    letterSpacing: 1.5,
  },

  // ── Overlays ──
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(5,5,18,0.72)',
    zIndex: 30,
  },
  dimOverlay: {
    backgroundColor: 'rgba(5,5,18,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    zIndex: 50,
  },
  countdownNum: {
    fontSize: 96,
    fontFamily: 'Inter_700Bold',
    color: '#FFFFFF',
    textShadowColor: '#5E5CE6',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 32,
  },
  countdownSub: {
    fontSize: 14,
    fontFamily: 'Inter_500Medium',
    color: '#5555AA',
    letterSpacing: 4,
    marginTop: 8,
  },
  overlayTitle: {
    fontSize: 34,
    fontFamily: 'Inter_700Bold',
    color: '#FFFFFF',
    letterSpacing: 5,
    marginBottom: 6,
  },
  deadTitle: {
    color: '#FF2D78',
    letterSpacing: 3,
  },
  deadSub: {
    fontSize: 16,
    fontFamily: 'Inter_400Regular',
    color: 'rgba(255,255,255,0.5)',
    marginBottom: 6,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#5E5CE6',
    borderRadius: 16,
    paddingHorizontal: 36,
    paddingVertical: 14,
  },
  primaryBtnText: {
    fontSize: 16,
    fontFamily: 'Inter_700Bold',
    color: '#FFFFFF',
    letterSpacing: 1,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 16,
    paddingHorizontal: 36,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  secondaryBtnText: {
    fontSize: 15,
    fontFamily: 'Inter_600SemiBold',
    color: '#FFFFFF',
    letterSpacing: 0.5,
  },
});
