import { createContext, useContext } from "react";

import { shortenMint } from "../format.js";

/** Off in demo mode, where every token is made up and has no Birdeye page. */
export const TokenLinksContext = createContext(true);

export function birdeyeTokenUrl(mintAddress: string): string {
  return `https://birdeye.so/solana/token/${encodeURIComponent(mintAddress)}?tab=trades&trades_layout=table`;
}

export interface TokenLinkProps {
  readonly mintAddress: string;
  /** Shown as the link text; the shortened mint stands in when there is none. */
  readonly symbol?: string | undefined;
}

/** A token name that opens the token's Birdeye page in a new tab. */
export function TokenLink({ mintAddress, symbol }: TokenLinkProps) {
  const name = symbol ?? shortenMint(mintAddress);
  const linked = useContext(TokenLinksContext);
  if (!linked) return <span className="token-name">{name}</span>;
  return (
    <a
      href={birdeyeTokenUrl(mintAddress)}
      target="_blank"
      rel="noopener noreferrer"
      className="token-link"
      title={`Open ${name} on Birdeye`}
    >
      {name}
      <ExternalLinkIcon />
    </a>
  );
}

function ExternalLinkIcon() {
  return (
    <svg
      className="external-icon"
      width="11"
      height="11"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M7 1.5h3.5V5M10.5 1.5 5.5 6.5M9 7.5v3H1.5V3h3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
