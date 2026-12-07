/**
 * Component pins for the bounded CPMM LP screen (contract revision 4, §6.4): each value is the commit
 * that last changed the component's source file, checked against `git log` by the screen's tests.
 *
 * The screen's own pin lives here rather than in `cpmm-lp-screen.ts`, so pinning the screen does not
 * change the file it pins. A pin refresh is a separate commit after the pinned source changes.
 */
export const CPMM_LP_SCREEN_COMPONENT_VERSIONS: Readonly<Record<string, string>> = Object.freeze({
  lpEvidence: "ea19833",
  poolStateAdapter: "52809e6",
  mintParser: "26f0ddd",
  acquisitionEvidence: "e3d875d",
  sanitizer: "378c893",
  requestSession: "67f91e5",
  poolAccountResponse: "fd88749",
  poolParser: "d087f94",
  screen: "ca83b09",
});

export const CPMM_LP_SCREEN_COMPONENT_SOURCES: Readonly<Record<string, string>> = Object.freeze({
  lpEvidence: "backend/src/candidate-scanner/RaydiumCpmmLpEvidence.ts",
  poolStateAdapter: "backend/src/candidate-scanner/RaydiumCpmmPoolStateAdapter.ts",
  mintParser: "backend/src/providers/solana-rpc/SolanaRpcMintAccountParser.ts",
  acquisitionEvidence: "backend/src/scripts/cpmm-pool-acquisition-evidence.ts",
  sanitizer: "backend/src/scripts/evidence-credential-sanitizer.ts",
  requestSession: "backend/src/candidate-scanner/PaperRequestSession.ts",
  poolAccountResponse: "backend/src/candidate-scanner/CpmmPoolAccountAcquisition.ts",
  poolParser: "backend/src/research/pilot/RaydiumCpmmParser.ts",
  screen: "backend/src/scripts/cpmm-lp-screen.ts",
});
