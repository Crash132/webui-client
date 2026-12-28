/** The app icon: a round speech bubble with a dot in it. Keep it the same as build/icon.svg. */
export const Logo = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
    <rect width="48" height="48" rx="11" fill="#12201f" />
    <path d="M12.95 29.60A13.2 13.2 0 1 1 19.66 35.64L11.75 37.67Z" fill="none" stroke="#6fe0cf" strokeWidth="4.6" strokeLinejoin="round" />
    <circle cx="24.6" cy="23.4" r="4.3" fill="#fff" />
  </svg>
)
