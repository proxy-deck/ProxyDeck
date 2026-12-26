import React from 'react';

interface BrandLogoProps {
  className?: string;
}

/**
 * ProxyDeck "Layered Routing Deck" brand mark.
 * Uses currentColor so it adapts seamlessly inside themed brand badges.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Secondary deck tracks */}
    <path
      d="M4.5 8H8.5"
      stroke="currentColor"
      strokeOpacity="0.45"
      strokeWidth="2.4"
      strokeLinecap="round"
    />
    <path
      d="M15.5 17H19.5"
      stroke="currentColor"
      strokeOpacity="0.45"
      strokeWidth="2.4"
      strokeLinecap="round"
    />

    {/* Primary proxy route: entry node -> S-curve conduit -> outbound arrowhead */}
    <path
      d="M7 17H9C12 17 12 8 15 8H18.8"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M16 5.2L19.2 8L16 10.8"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="5.2" cy="17" r="2.2" fill="currentColor" />
  </svg>
);
