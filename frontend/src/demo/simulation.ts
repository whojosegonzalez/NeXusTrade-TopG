// A browser-only paper-trading simulation for demo mode. It mirrors the shape of the paper
// daemon's session snapshot, but every symbol, mint and price here is made up. Nothing in this
// file touches the network, the daemon or the wallet.

import type {
  ActivityLogEntry,
  DrawdownState,
  RatchetTier,
  SessionControlAction,
  WatchlistCandidateItem,
} from "@nexustrade/shared";

import type { OverviewSession, SessionClosedTrade } from "../sessionTypes.js";
import type { ObservationReport } from "../observationReport.js";
import { createRandom, deriveSeed, type Random } from "./random.js";

/** The daemon writes a snapshot every 3 s; the simulation moves in the same steps. */
export const TICK_MS = 3_000;

const SOL_USD = 150;
const TOKEN_SUPPLY = 1_000_000_000;
const MAX_WATCHLIST = 16;
/** Dropped tokens kept on the list before the oldest makes room. */
const KEEP_DROPPED = 5;
/** Dropped tokens kept on a full list so some are always in view. */
const MIN_DROPPED_SHOWN = 2;
const DISCOVERY_CHANCE = 0.07;
const BUY_CHANCE = 0.08;
/** Sellers dominate when the smoothed buy/sell ratio stays below this. */
const SELLER_DOMINANCE_RATIO = 0.7;
const RATIO_SMOOTHING = 0.08;
const MAX_LOGS = 60;

/** Real codes from the scanner and watchlist service. */
export const DEMO_REJECTION_CODES = [
  "REJECTED_UNLOCKED_LP_RISK",
  "REJECTED_NET_SELLER_DOMINANCE",
  "EXCEEDED_MAX_WATCHLIST_AGE_20M",
  "EXCEEDED_MAX_WATCHLIST_AGE_60M",
] as const;

/** Real exit reason codes from the daemon and its ratchet. */
export const DEMO_EXIT_CODES = [
  "UNCONFIRMED_PRE_BREAKEVEN_CUT",
  "CATASTROPHIC_HARD_STOP",
  "ARMED_BREAKEVEN_BREACH",
  "RATCHET_TIER_1_BREACH",
  "RATCHET_TIER_2_BREACH",
  "HARD_TAKE_PROFIT_CAP_TRIGGERED",
  "STAGNANCY_TIMEOUT_EXIT",
  "MANUAL_OPERATOR_EXIT",
  "SESSION_DURATION_CASHOUT",
] as const;

// Simplified ratchet, after the daemon's defaults (DynamicRatchetTypes): a −10% stop before
// breakeven is armed, breakeven armed at +10% peak, tier 1 at +20% (floor +10%), tier 2 at
// +48.5% (floor +35%), and a +80% take-profit cap.
const PRE_BREAKEVEN_STOP_BPS = -1_000;
const CATASTROPHIC_BPS = -1_200;
const DRAWDOWN_TRIGGER_BPS = -800;
const DRAWDOWN_RECOVERY_BPS = -500;
const RUNNING_PEAK_BPS = 500;
const ARMED_PEAK_BPS = 1_000;
const ARMED_FLOOR_BPS = 50;
const TIER_1_PEAK_BPS = 2_000;
const TIER_1_FLOOR_BPS = 1_000;
const TIER_2_PEAK_BPS = 4_850;
const TIER_2_FLOOR_BPS = 3_500;
const TAKE_PROFIT_BPS = 8_000;
const STAGNANT_AFTER_MS = 20 * 60_000;
const STAGNANT_BAND_BPS = 300;

// Buy rules, after the dashboard's default strategy thresholds.
const MIN_LMC = 0.15;
const MAX_LMC = 0.55;
const MIN_BUY_SELL = 1.5;
const MIN_VOLUME_USD = 2_500;
const MIN_AGE_SEC = 300;
const MIN_LP_BURN = 90;

const SYLLABLES = [
  "ZOR",
  "BLIP",
  "FLUX",
  "MOO",
  "QUAK",
  "NIM",
  "GLO",
  "TRUF",
  "PIX",
  "WOB",
  "KRA",
  "LUM",
  "SNO",
  "FIZ",
  "YON",
  "DUB",
  "PLO",
  "VEX",
  "JIB",
  "GRU",
] as const;

/** "Mixed" is a typical choppy session; "Profitable" a good one, with the same rules. */
export type DemoScenario = "mixed" | "profitable";

export const DEMO_SCENARIOS: readonly DemoScenario[] = ["mixed", "profitable"];

/** How the made-up market moves. The trading rules are the same in every scenario. */
interface MarketTuning {
  /** Each token's per-tick log drift is drawn from N(mean, sd), and redrawn now and then. */
  readonly driftMean: number;
  readonly driftSd: number;
  /** Chance per tick that a token's drift is redrawn: how long its trend, and the signal, last. */
  readonly driftRedraw: number;
  /** Per-tick volatility, drawn once per token. */
  readonly volMin: number;
  readonly volMax: number;
  /** Chance per tick of a sudden jump, and the share of jumps that are dumps. */
  readonly jumpChance: number;
  readonly dumpShare: number;
  /** How strongly the buy/sell ratio reflects a token's drift: the entry signal's quality. */
  readonly signal: number;
}

const MARKETS: Readonly<Record<DemoScenario, MarketTuning>> = {
  mixed: {
    driftMean: -0.0002,
    driftSd: 0.0018,
    driftRedraw: 0.02,
    volMin: 0.008,
    volMax: 0.02,
    jumpChance: 0.008,
    dumpShare: 0.6,
    signal: 150,
  },
  profitable: {
    // A calmer market with fewer dumps, where trends last longer and the buy/sell ratio
    // reflects them more reliably: the same rules then win a little more often.
    driftMean: 0,
    driftSd: 0.0009,
    driftRedraw: 0.015,
    volMin: 0.004,
    volMax: 0.007,
    jumpChance: 0.001,
    dumpShare: 0.5,
    signal: 2_000,
  },
};

export interface SimulationConfig {
  readonly seed: number;
  /** Defaults to "mixed". */
  readonly scenario?: DemoScenario;
  readonly sessionId: string;
  readonly startedAtMs: number;
  readonly initialPortfolioSol: number;
  readonly durationHours: number;
  readonly positionSizeSol: number;
  readonly maxOpenPositions: number;
}

export const DEFAULT_DEMO_CONFIG: Omit<SimulationConfig, "seed" | "startedAtMs"> = {
  sessionId: "demo-session",
  initialPortfolioSol: 10,
  durationHours: 4,
  positionSizeSol: 0.5,
  maxOpenPositions: 3,
};

type Provenance = "OBSERVED" | "DERIVED" | "PLACEHOLDER" | "UNAVAILABLE";

interface SimToken {
  readonly id: number;
  readonly symbol: string;
  readonly mintAddress: string;
  readonly poolId: string;
  priceSol: number;
  drift: number;
  readonly vol: number;
  lmcRatio: number;
  lpBurnPct: number | null;
  readonly provenance?: Readonly<Record<string, Provenance>>;
  ageSec: number;
  tx5m: number;
  readonly avgTradeUsd: number;
  buys5m: number;
  sells5m: number;
  status: "WATCHING" | "BUY_TRIGGERED" | "DROPPED";
  rejectionReason?: string;
  readonly discoveredAtMs: number;
  ticksOnList: number;
  /** The buy/sell ratio, smoothed over the last minute or so. */
  ratioTrend: number;
}

interface SimPosition {
  readonly positionId: string;
  readonly tokenId: number;
  readonly symbol: string;
  readonly mintAddress: string;
  readonly entryPriceSol: number;
  readonly tokensHeld: number;
  readonly costBasisSol: number;
  readonly openedAtMs: number;
  spotPriceSol: number;
  peakPriceSol: number;
  currentPnlBps: number;
  peakGainBps: number;
  currentStopFloorBps: number;
  activeTier: RatchetTier;
  drawdownState: DrawdownState;
}

/** A closed trade, with the peak and final tier the history ledger records. */
export interface SimTrade extends SessionClosedTrade {
  readonly symbol: string;
  readonly peakGainBps: number;
  readonly finalTier: "BASELINE" | "TIER_1" | "TIER_2";
}

export type SimStatus = "RUNNING" | "PAUSED" | "EXITING" | "COMPLETED" | "HALTED";

/** What the daemon's observation tracker keeps per candidate, from first sight. */
interface Observation {
  readonly symbol: string;
  readonly mintAddress: string;
  readonly firstPriceSol: number;
  readonly firstSeenMs: number;
  cohort: "WATCHLIST_RADAR" | "FILTERED_REJECTED" | "EXECUTED_BUY";
  rejectionReason?: string;
  peakPriceSol: number;
  lowestPriceSol: number;
  lastSeenMs: number;
}

export interface SimulationState {
  readonly config: SimulationConfig;
  readonly random: Random;
  /** Draws the health line's tick errors, apart from the market's draws. */
  readonly healthRandom: Random;
  readonly market: MarketTuning;
  /** Tick errors in a row, as the daemon counts them; demo streaks never reach its halt at 3. */
  errorStreak: number;
  /** Every candidate seen, kept after it leaves the watchlist, for the Filters report. */
  readonly observations: Map<number, Observation>;
  tick: number;
  nowMs: number;
  status: SimStatus;
  haltReason?: string;
  cashSol: number;
  tokens: SimToken[];
  positions: SimPosition[];
  trades: SimTrade[];
  logs: ActivityLogEntry[];
  nextTokenId: number;
  nextPositionId: number;
  tokensSeen: number;
}

export function createSimulation(config: SimulationConfig): SimulationState {
  const state: SimulationState = {
    config,
    random: createRandom(config.seed),
    healthRandom: createRandom(deriveSeed(config.seed, 7_777)),
    market: MARKETS[config.scenario ?? "mixed"],
    errorStreak: 0,
    observations: new Map(),
    tick: 0,
    nowMs: config.startedAtMs,
    status: "RUNNING",
    cashSol: config.initialPortfolioSol,
    tokens: [],
    positions: [],
    trades: [],
    logs: [],
    nextTokenId: 1,
    nextPositionId: 1,
    tokensSeen: 0,
  };
  log(state, "INFO", `Demo session started with ${config.initialPortfolioSol} SOL`);
  // A few tokens are already on the radar, so the first buys come early.
  for (let index = 0; index < 4; index += 1) addToken(state, state.random.between(240, 600));
  return state;
}

export function isFinished(state: SimulationState): boolean {
  return state.status === "COMPLETED" || state.status === "HALTED";
}

/** Advances the simulation by one 3 s tick. */
export function stepSimulation(state: SimulationState): void {
  if (isFinished(state)) return;
  state.tick += 1;
  state.nowMs += TICK_MS;
  // A feed hiccup now and then: an error, sometimes a second, then a clean tick resets it.
  state.errorStreak =
    state.errorStreak > 0
      ? state.healthRandom.chance(0.4)
        ? Math.min(2, state.errorStreak + 1)
        : 0
      : state.healthRandom.chance(0.003)
        ? 1
        : 0;

  for (const token of state.tokens) moveToken(state, token);
  for (const position of [...state.positions]) updatePosition(state, position);
  evaluateWatchlist(state);
  if (state.status === "RUNNING" && state.random.chance(DISCOVERY_CHANCE)) {
    addToken(state, state.random.between(120, 900));
  }

  const elapsedMs = state.nowMs - state.config.startedAtMs;
  if (elapsedMs >= state.config.durationHours * 3_600_000) {
    for (const position of [...state.positions]) {
      closePosition(state, position, "SESSION_DURATION_CASHOUT");
    }
    finish(state, "COMPLETED", "DURATION_ELAPSED");
    log(state, "CONTROL", "Session time ended; all positions closed");
  } else if (state.status === "EXITING" && state.positions.length === 0) {
    finish(state, "COMPLETED");
    log(state, "CONTROL", "Wind-down finished; no positions left");
  }
}

/** Runs until the session ends (or the tick limit), as the history generator does. */
export function runToEnd(state: SimulationState, maxTicks = 1_000_000): void {
  for (let index = 0; index < maxTicks && !isFinished(state); index += 1) stepSimulation(state);
}

/** Applies a session control action to the simulation only. */
export function applyCommand(
  state: SimulationState,
  action: SessionControlAction,
  targetPositionId?: string,
): void {
  if (isFinished(state)) return;
  switch (action) {
    case "PAUSE":
      if (state.status === "RUNNING") {
        state.status = "PAUSED";
        log(state, "CONTROL", "Session paused: no new buys; open positions keep their stops");
      }
      return;
    case "RESUME":
      if (state.status === "PAUSED") {
        state.status = "RUNNING";
        log(state, "CONTROL", "Session resumed");
      }
      return;
    case "START_EXITING":
      if (state.status === "RUNNING" || state.status === "PAUSED") {
        state.status = "EXITING";
        log(state, "CONTROL", "Start exiting: no new buys; open positions ride to their exits");
        if (state.positions.length === 0) finish(state, "COMPLETED");
      }
      return;
    case "MANUAL_EXIT": {
      const position = state.positions.find((item) => item.positionId === targetPositionId);
      if (position) {
        log(state, "CONTROL", "Close requested", position);
        closePosition(state, position, "MANUAL_OPERATOR_EXIT");
        if (state.status === "EXITING" && state.positions.length === 0) finish(state, "COMPLETED");
      }
      return;
    }
    case "EMERGENCY_STOP": {
      const count = state.positions.length;
      for (const position of [...state.positions]) {
        closePosition(state, position, "MANUAL_OPERATOR_EXIT");
      }
      finish(state, "HALTED", "MANUAL_STOP");
      log(state, "CONTROL", `Emergency stop: closed ${count} position${count === 1 ? "" : "s"}`);
      return;
    }
  }
}

function finish(state: SimulationState, status: "COMPLETED" | "HALTED", haltReason?: string) {
  state.status = status;
  if (haltReason) state.haltReason = haltReason;
}

function log(
  state: SimulationState,
  type: ActivityLogEntry["type"],
  message: string,
  token?: { readonly symbol: string; readonly mintAddress: string },
) {
  state.logs.unshift({
    timestamp: state.nowMs,
    type,
    message,
    ...(token ? { symbol: token.symbol, mintAddress: token.mintAddress } : {}),
  });
  if (state.logs.length > MAX_LOGS) state.logs.length = MAX_LOGS;
}

function makeSymbol(state: SimulationState): string {
  const { random } = state;
  const base = `${random.pick(SYLLABLES)}${random.pick(SYLLABLES)}`;
  const taken = new Set(state.tokens.map((token) => token.symbol));
  return taken.has(base) ? `${base}${state.nextTokenId}` : base;
}

/** Obviously fake: "DEMO0007xxxx…fake". */
export function demoMint(id: number): string {
  return `DEMO${String(id).padStart(4, "0")}${"x".repeat(32)}fake`;
}

function addToken(state: SimulationState, ageSec: number) {
  if (!makeRoom(state)) return;
  const { random, market } = state;
  const id = state.nextTokenId;
  const symbol = makeSymbol(state);
  state.nextTokenId += 1;

  const lpRoll = random.next();
  const lpBurnPct =
    lpRoll < 0.78
      ? 100
      : lpRoll < 0.88
        ? Math.round(random.between(95, 99.9) * 10) / 10
        : lpRoll < 0.95
          ? Math.round(random.between(40, 85))
          : null;
  const provenanceRoll = random.next();
  const provenance: Readonly<Record<string, Provenance>> | undefined =
    lpBurnPct === null
      ? { lpBurnPct: "UNAVAILABLE" }
      : provenanceRoll < 0.08
        ? { liquidityUsd: "PLACEHOLDER" }
        : undefined;

  const tx5m = random.int(20, 400);
  const token: SimToken = {
    id,
    symbol,
    mintAddress: demoMint(id),
    poolId: `demo-pool-${id}`,
    // Market caps of about $25k to $1.5M, like the pump tokens the scanner watches.
    priceSol: 10 ** random.between(-6.8, -5),
    drift: market.driftMean + random.normal() * market.driftSd,
    vol: random.between(market.volMin, market.volMax),
    lmcRatio: random.between(0.08, 0.9),
    lpBurnPct,
    ...(provenance ? { provenance } : {}),
    ageSec: Math.round(ageSec),
    tx5m,
    avgTradeUsd: random.between(30, 150),
    buys5m: Math.round(tx5m * 0.55),
    sells5m: tx5m - Math.round(tx5m * 0.55),
    status: "WATCHING",
    discoveredAtMs: state.nowMs,
    ticksOnList: 0,
    ratioTrend: 1.2,
  };
  state.tokens.push(token);
  state.tokensSeen += 1;
  state.observations.set(id, {
    symbol,
    mintAddress: token.mintAddress,
    firstPriceSol: token.priceSol,
    firstSeenMs: state.nowMs,
    cohort: "WATCHLIST_RADAR",
    peakPriceSol: token.priceSol,
    lowestPriceSol: token.priceSol,
    lastSeenMs: state.nowMs,
  });
  log(state, "INFO", "added to the watchlist", token);
}

/**
 * Keeps the watchlist at most MAX_WATCHLIST long, keeping a few dropped tokens in view: past
 * KEEP_DROPPED the oldest dropped token goes; otherwise the oldest bought token whose position
 * has closed; otherwise the oldest dropped one while more than MIN_DROPPED_SHOWN remain. False
 * when nothing can go, and the new token waits.
 */
function makeRoom(state: SimulationState): boolean {
  if (state.tokens.length < MAX_WATCHLIST) return true;
  const held = new Set(state.positions.map((position) => position.tokenId));
  const dropped = state.tokens.filter((token) => token.status === "DROPPED").length;
  const oldestDropped = state.tokens.findIndex((token) => token.status === "DROPPED");
  const oldestClosed = state.tokens.findIndex(
    (token) => token.status === "BUY_TRIGGERED" && !held.has(token.id),
  );
  const index =
    dropped > KEEP_DROPPED
      ? oldestDropped
      : oldestClosed >= 0
        ? oldestClosed
        : dropped > MIN_DROPPED_SHOWN
          ? oldestDropped
          : -1;
  if (index < 0) return false;
  state.tokens.splice(index, 1);
  return true;
}

function moveToken(state: SimulationState, token: SimToken) {
  const { random, market } = state;
  const shock = token.drift + token.vol * random.normal();
  // Occasional jumps: dumps down, or pops up.
  const jump = random.chance(market.jumpChance)
    ? random.chance(market.dumpShare)
      ? Math.log(1 - random.between(0.1, 0.35))
      : Math.log(1 + random.between(0.06, 0.18))
    : 0;
  token.priceSol *= Math.exp(shock + jump);
  if (random.chance(market.driftRedraw)) {
    token.drift = market.driftMean + random.normal() * market.driftSd;
  }

  token.ageSec += TICK_MS / 1000;
  token.ticksOnList += 1;
  token.lmcRatio = Math.min(1.4, Math.max(0.05, token.lmcRatio * Math.exp(0.01 * random.normal())));
  token.tx5m = Math.max(0, Math.round(token.tx5m * random.between(0.93, 1.08) + random.int(0, 3)));
  const ratio = Math.min(
    9,
    Math.max(0.1, 1.2 * Math.exp(token.drift * market.signal + 0.35 * random.normal())),
  );
  token.buys5m = Math.round((token.tx5m * ratio) / (1 + ratio));
  token.sells5m = token.tx5m - token.buys5m;

  const observation = state.observations.get(token.id);
  if (observation) {
    observation.peakPriceSol = Math.max(observation.peakPriceSol, token.priceSol);
    observation.lowestPriceSol = Math.min(observation.lowestPriceSol, token.priceSol);
    observation.lastSeenMs = state.nowMs;
  }
}

function buyToSellRatio(token: SimToken): number {
  // The watchlist service's formula.
  if (token.sells5m > 0) return token.buys5m / token.sells5m;
  return token.buys5m > 0 ? 999 : 1;
}

function marketCapUsd(token: SimToken): number {
  return token.priceSol * TOKEN_SUPPLY * SOL_USD;
}

function evaluateWatchlist(state: SimulationState) {
  for (const token of state.tokens) {
    if (token.status !== "WATCHING") continue;
    const ratio = buyToSellRatio(token);
    const liquidityUsd = token.lmcRatio * marketCapUsd(token);
    token.ratioTrend += (ratio - token.ratioTrend) * RATIO_SMOOTHING;
    const maxAgeSec = liquidityUsd >= 20_000 ? 3_600 : 1_200;

    if ((token.lpBurnPct === null || token.lpBurnPct < MIN_LP_BURN) && token.ticksOnList >= 2) {
      drop(state, token, "REJECTED_UNLOCKED_LP_RISK");
    } else if (token.ticksOnList >= 20 && token.ratioTrend < SELLER_DOMINANCE_RATIO) {
      drop(state, token, "REJECTED_NET_SELLER_DOMINANCE");
    } else if (token.ageSec > maxAgeSec) {
      drop(
        state,
        token,
        maxAgeSec === 3_600 ? "EXCEEDED_MAX_WATCHLIST_AGE_60M" : "EXCEEDED_MAX_WATCHLIST_AGE_20M",
      );
    } else if (
      state.status === "RUNNING" &&
      state.positions.length < state.config.maxOpenPositions &&
      state.cashSol >= state.config.positionSizeSol &&
      token.provenance === undefined &&
      token.lpBurnPct !== null &&
      token.lpBurnPct >= MIN_LP_BURN &&
      token.ageSec >= MIN_AGE_SEC &&
      ratio >= MIN_BUY_SELL &&
      token.lmcRatio >= MIN_LMC &&
      token.lmcRatio <= MAX_LMC &&
      token.tx5m * token.avgTradeUsd >= MIN_VOLUME_USD &&
      state.random.chance(BUY_CHANCE)
    ) {
      openPosition(state, token);
    }
  }
}

function drop(state: SimulationState, token: SimToken, reason: string) {
  token.status = "DROPPED";
  token.rejectionReason = reason;
  const observation = state.observations.get(token.id);
  if (observation) {
    observation.cohort = "FILTERED_REJECTED";
    observation.rejectionReason = reason;
  }
  log(state, "ALERT", `dropped: ${reason}`, token);
}

function openPosition(state: SimulationState, token: SimToken) {
  const costBasisSol = state.config.positionSizeSol;
  const entryPriceSol = token.priceSol;
  const position: SimPosition = {
    positionId: `demo-pos-${state.nextPositionId}`,
    tokenId: token.id,
    symbol: token.symbol,
    mintAddress: token.mintAddress,
    entryPriceSol,
    tokensHeld: costBasisSol / entryPriceSol,
    costBasisSol,
    openedAtMs: state.nowMs,
    spotPriceSol: entryPriceSol,
    peakPriceSol: entryPriceSol,
    currentPnlBps: 0,
    peakGainBps: 0,
    currentStopFloorBps: PRE_BREAKEVEN_STOP_BPS,
    activeTier: "HARD_STOP",
    drawdownState: "NORMAL",
  };
  state.nextPositionId += 1;
  state.cashSol -= costBasisSol;
  state.positions.push(position);
  token.status = "BUY_TRIGGERED";
  const observation = state.observations.get(token.id);
  if (observation) observation.cohort = "EXECUTED_BUY";
  log(state, "BUY", `bought ${costBasisSol} SOL at ${entryPriceSol.toPrecision(4)} SOL`, token);
}

const TIER_LABEL: Readonly<Record<RatchetTier, string>> = {
  HARD_STOP: "entry stop",
  TIER_0_DRAWDOWN: "smart hold",
  RUNNING: "running",
  SCRATCH: "breakeven armed",
  TIER_1: "tier 1",
  TIER_2: "tier 2",
};

function updatePosition(state: SimulationState, position: SimPosition) {
  const token = state.tokens.find((item) => item.id === position.tokenId);
  if (!token) return;
  position.spotPriceSol = token.priceSol;
  position.peakPriceSol = Math.max(position.peakPriceSol, token.priceSol);
  const pnlBps = Math.round((token.priceSol / position.entryPriceSol - 1) * 10_000);
  position.currentPnlBps = pnlBps;
  position.peakGainBps = Math.max(position.peakGainBps, pnlBps);

  const before = position.activeTier;
  const peak = position.peakGainBps;
  if (peak >= TIER_2_PEAK_BPS) {
    position.activeTier = "TIER_2";
    position.currentStopFloorBps = Math.max(position.currentStopFloorBps, TIER_2_FLOOR_BPS);
  } else if (peak >= TIER_1_PEAK_BPS) {
    position.activeTier = "TIER_1";
    position.currentStopFloorBps = Math.max(position.currentStopFloorBps, TIER_1_FLOOR_BPS);
  } else if (peak >= ARMED_PEAK_BPS) {
    position.activeTier = "SCRATCH";
    position.currentStopFloorBps = Math.max(position.currentStopFloorBps, ARMED_FLOOR_BPS);
  } else if (pnlBps <= DRAWDOWN_TRIGGER_BPS) {
    position.activeTier = "TIER_0_DRAWDOWN";
    position.drawdownState = "EVALUATING_DRAWDOWN";
  } else if (position.activeTier !== "TIER_0_DRAWDOWN" || pnlBps >= DRAWDOWN_RECOVERY_BPS) {
    position.activeTier = peak >= RUNNING_PEAK_BPS ? "RUNNING" : "HARD_STOP";
    position.drawdownState = "NORMAL";
  }
  if (position.activeTier !== "TIER_0_DRAWDOWN") position.drawdownState = "NORMAL";
  if (before !== position.activeTier && isUpgrade(before, position.activeTier)) {
    log(
      state,
      "RATCHET",
      `stop floor ${formatBps(position.currentStopFloorBps)} (${TIER_LABEL[position.activeTier]})`,
      position,
    );
  }

  if (pnlBps >= TAKE_PROFIT_BPS) {
    closePosition(state, position, "HARD_TAKE_PROFIT_CAP_TRIGGERED");
  } else if (pnlBps <= position.currentStopFloorBps) {
    const reason =
      position.activeTier === "TIER_2"
        ? "RATCHET_TIER_2_BREACH"
        : position.activeTier === "TIER_1"
          ? "RATCHET_TIER_1_BREACH"
          : position.activeTier === "SCRATCH"
            ? "ARMED_BREAKEVEN_BREACH"
            : pnlBps <= CATASTROPHIC_BPS
              ? "CATASTROPHIC_HARD_STOP"
              : "UNCONFIRMED_PRE_BREAKEVEN_CUT";
    closePosition(state, position, reason);
  } else if (
    state.nowMs - position.openedAtMs >= STAGNANT_AFTER_MS &&
    Math.abs(pnlBps) < STAGNANT_BAND_BPS
  ) {
    closePosition(state, position, "STAGNANCY_TIMEOUT_EXIT");
  }
}

/** The ratchet tiers that raise the stop floor, lowest first. */
const LOCKING_TIERS: readonly RatchetTier[] = ["SCRATCH", "TIER_1", "TIER_2"];

function isUpgrade(before: RatchetTier, after: RatchetTier): boolean {
  return LOCKING_TIERS.indexOf(after) > LOCKING_TIERS.indexOf(before);
}

function formatBps(bps: number): string {
  const pct = bps / 100;
  return `${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(2)}%`;
}

function closePosition(state: SimulationState, position: SimPosition, exitReason: string) {
  const exitPriceSol = position.spotPriceSol;
  const proceedsSol = position.tokensHeld * exitPriceSol;
  const realizedPnlSol = proceedsSol - position.costBasisSol;
  const trade: SimTrade = {
    positionId: position.positionId,
    mintAddress: position.mintAddress,
    symbol: position.symbol,
    entryPriceSol: position.entryPriceSol,
    exitPriceSol,
    costBasisSol: position.costBasisSol,
    proceedsSol,
    realizedPnlSol,
    realizedPnlBps: Math.round((exitPriceSol / position.entryPriceSol - 1) * 10_000),
    exitReason,
    openedAtMs: position.openedAtMs,
    closedAtMs: state.nowMs,
    peakGainBps: position.peakGainBps,
    finalTier:
      position.activeTier === "TIER_2"
        ? "TIER_2"
        : position.activeTier === "TIER_1"
          ? "TIER_1"
          : "BASELINE",
  };
  state.cashSol += proceedsSol;
  state.trades.push(trade);
  state.positions = state.positions.filter((item) => item !== position);
  log(
    state,
    realizedPnlSol >= 0 ? "RATCHET" : "SELL",
    `sold at ${exitPriceSol.toPrecision(4)} SOL: ${exitReason}, ${realizedPnlSol >= 0 ? "+" : "−"}${Math.abs(realizedPnlSol).toFixed(4)} SOL (${formatBps(trade.realizedPnlBps)})`,
    position,
  );
}

function provenanceOf(token: SimToken): WatchlistCandidateItem["metricProvenance"] {
  const observed: Record<string, Provenance> = {
    liquidityUsd: "OBSERVED",
    marketCapUsd: "OBSERVED",
    volume5mUsd: "OBSERVED",
    buys5m: "OBSERVED",
    sells5m: "OBSERVED",
    tokenAgeSec: "OBSERVED",
    lpBurnPct: "DERIVED",
  };
  return { ...observed, ...token.provenance };
}

/** The simulation as the Overview reads a session feed. */
export function toSession(state: SimulationState, lastTickAtMs: number): OverviewSession {
  const { config } = state;
  const positionValue = state.positions.reduce(
    (total, position) => total + position.tokensHeld * position.spotPriceSol,
    0,
  );
  const unrealizedPnlSol = state.positions.reduce(
    (total, position) =>
      total + position.tokensHeld * position.spotPriceSol - position.costBasisSol,
    0,
  );
  const realizedPnlSol = state.trades.reduce((total, trade) => total + trade.realizedPnlSol, 0);
  const currentPortfolioSol = state.cashSol + positionValue;
  const netSessionPnlSol = currentPortfolioSol - config.initialPortfolioSol;
  // As the daemon's ledger counts them: above 0 SOL wins, below 0 loses, exactly 0 scratches.
  const wins = state.trades.filter((trade) => trade.realizedPnlSol > 0).length;
  const losses = state.trades.filter((trade) => trade.realizedPnlSol < 0).length;

  return {
    sessionId: config.sessionId,
    status: state.status,
    ...(state.haltReason ? { haltReason: state.haltReason } : {}),
    startedAtMs: config.startedAtMs,
    lastTickAtMs,
    durationHours: config.durationHours,
    elapsedSeconds: Math.floor((state.nowMs - config.startedAtMs) / 1000),
    initialPortfolioSol: config.initialPortfolioSol,
    currentPortfolioSol,
    realizedPnlSol,
    unrealizedPnlSol,
    netSessionPnlSol,
    netSessionPnlPct: (netSessionPnlSol / config.initialPortfolioSol) * 100,
    openPositionCount: state.positions.length,
    maxConcurrentPositions: config.maxOpenPositions,
    closedTradesCount: state.trades.length,
    closedTrades: state.trades.map((trade) => ({ ...trade })),
    winsCount: wins,
    lossesCount: losses,
    scratchesCount: state.trades.length - wins - losses,
    // The health line: generated tick errors, and no unresolved positions in a simulation.
    consecutiveErrorCount: state.errorStreak,
    unresolvedPositionCount: 0,
    currentCashSol: state.cashSol,
    openPositions: state.positions.map((position) => ({
      positionId: position.positionId,
      mintAddress: position.mintAddress,
      symbol: position.symbol,
      entryPriceSol: position.entryPriceSol,
      spotPriceSol: position.spotPriceSol,
      peakPriceSol: position.peakPriceSol,
      currentPnlBps: position.currentPnlBps,
      peakGainBps: position.peakGainBps,
      currentStopFloorBps: position.currentStopFloorBps,
      activeTier: position.activeTier,
      drawdownState: position.drawdownState,
      openedAtMs: position.openedAtMs,
      costBasisSol: position.costBasisSol,
      tokensHeld: position.tokensHeld,
    })),
    watchlist: state.tokens.map((token) => {
      const marketCap = marketCapUsd(token);
      return {
        poolId: token.poolId,
        mintAddress: token.mintAddress,
        symbol: token.symbol,
        liquidityUsd: token.lmcRatio * marketCap,
        marketCapUsd: marketCap,
        lmcRatio: token.lmcRatio,
        lpBurnPct: token.lpBurnPct,
        assetAgeSeconds: token.ageSec,
        volume5mUsd: token.tx5m * token.avgTradeUsd,
        buys5m: token.buys5m,
        sells5m: token.sells5m,
        buyToSellRatio: buyToSellRatio(token),
        status: token.status,
        ...(token.rejectionReason ? { rejectionReason: token.rejectionReason } : {}),
        discoveredAt: new Date(token.discoveredAtMs).toISOString(),
        lastEvaluatedAt: new Date(state.nowMs).toISOString(),
        metricProvenance: provenanceOf(token),
      };
    }),
    recentActivityLogs: state.logs.map((entry) => ({ ...entry })),
  };
}

const gainBps = (from: number, to: number) => Math.round((to / from - 1) * 10_000);

/**
 * The session's observation report, built as the daemon's tracker builds its own: missed winners
 * are candidates not bought that rose 15% or more from the first price seen, avoided rugs are
 * rejected ones that fell 30% or more.
 */
export function toObservationReport(state: SimulationState): ObservationReport {
  const records = [...state.observations.values()];
  const rejected = records.filter((record) => record.cohort === "FILTERED_REJECTED");
  const breakdown: Record<string, number> = {};
  for (const record of rejected) {
    const reason = record.rejectionReason ?? "UNKNOWN";
    breakdown[reason] = (breakdown[reason] ?? 0) + 1;
  }
  return {
    generatedAt: new Date(state.nowMs).toISOString(),
    totalCandidatesObserved: records.length,
    executedBuysCount: records.filter((record) => record.cohort === "EXECUTED_BUY").length,
    watchlistRadarCount: records.filter((record) => record.cohort === "WATCHLIST_RADAR").length,
    filteredRejectedCount: rejected.length,
    rejectionReasonBreakdown: breakdown,
    missedWinners: records
      .filter(
        (record) =>
          record.cohort !== "EXECUTED_BUY" &&
          gainBps(record.firstPriceSol, record.peakPriceSol) >= 1_500,
      )
      .sort(
        (left, right) =>
          right.peakPriceSol / right.firstPriceSol - left.peakPriceSol / left.firstPriceSol,
      )
      .map((record) => ({
        symbol: record.symbol,
        mintAddress: record.mintAddress,
        cohort: record.cohort,
        ...(record.rejectionReason ? { rejectionReason: record.rejectionReason } : {}),
        initialPriceSol: record.firstPriceSol,
        peakPriceSol: record.peakPriceSol,
        peakGainPct: gainBps(record.firstPriceSol, record.peakPriceSol) / 100,
        durationMinutes: Math.max(1, Math.round((record.lastSeenMs - record.firstSeenMs) / 60_000)),
      })),
    avoidedRugs: rejected
      .filter((record) => gainBps(record.firstPriceSol, record.lowestPriceSol) <= -3_000)
      .sort(
        (left, right) =>
          left.lowestPriceSol / left.firstPriceSol - right.lowestPriceSol / right.firstPriceSol,
      )
      .map((record) => ({
        symbol: record.symbol,
        mintAddress: record.mintAddress,
        ...(record.rejectionReason ? { rejectionReason: record.rejectionReason } : {}),
        initialPriceSol: record.firstPriceSol,
        lowestPriceSol: record.lowestPriceSol,
        maxLossPct: gainBps(record.firstPriceSol, record.lowestPriceSol) / 100,
      })),
  };
}
