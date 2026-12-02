/** Explicit manifest selector for window-scoped failed-transaction semantics. */
export const CPMM_WINDOW_SCOPED_FAILURES = "WINDOW_SCOPED_FAILURES_V1" as const;
export type CpmmWindowSemantics = typeof CPMM_WINDOW_SCOPED_FAILURES;

export type CpmmWindowPlacement = "IN" | "OUT" | "AFTER_CUTOFF" | "UNKNOWN";

/** An application-side proof lookup, not a field accepted from a ledger document. */
export interface CpmmCorroboratedSlot {
  readonly poolAddress: string;
  readonly candidateMint: string;
  readonly signature: string;
  readonly epoch: number;
  readonly sequence: number;
  readonly hostReceivedAtMs: number;
  readonly slot: number;
  readonly factKind: string;
  readonly factCode: string | null;
  /** Only populated when the exact replayed notification and response report the same error. */
  readonly transactionErrorDigest: string | null;
}

const SEALED_SLOTS = new WeakMap<object, readonly CpmmCorroboratedSlot[]>();

/** Called by the observation verifier after integrity, retention and binding checks. */
export function bindCpmmCorroboratedSlots(
  verification: object,
  slots: readonly CpmmCorroboratedSlot[],
): void {
  SEALED_SLOTS.set(verification, Object.freeze(slots.map((p) => Object.freeze({ ...p }))));
}

export function cpmmCorroboratedSlots(verification: unknown): readonly CpmmCorroboratedSlot[] {
  return typeof verification === "object" && verification !== null
    ? (SEALED_SLOTS.get(verification) ?? [])
    : [];
}

export interface CpmmWindowBounds {
  readonly startMs: number;
  readonly endMs: number;
  readonly cutoffSlot: number;
  readonly cutoffMs: number;
}

/** Preserve the legacy two-field path; only a corroborated slot may exclude a null-time record. */
export function placeCpmmWindowRecord(
  slot: unknown,
  blockTimeSec: unknown,
  bounds: CpmmWindowBounds,
  slotCorroborated: boolean,
): CpmmWindowPlacement {
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 0) return "UNKNOWN";
  if (slotCorroborated && slot > bounds.cutoffSlot) return "AFTER_CUTOFF";
  if (typeof blockTimeSec !== "number" || !Number.isSafeInteger(blockTimeSec) || blockTimeSec < 0) {
    return "UNKNOWN";
  }
  const time = blockTimeSec * 1000;
  if (slot > bounds.cutoffSlot || time > bounds.cutoffMs) return "AFTER_CUTOFF";
  return time >= bounds.startMs && time < bounds.endMs ? "IN" : "OUT";
}
