/** A window with a caret in it: a chat box that lives on the desktop. */
export const Logo = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
    <path d="M10 5h28a7 7 0 0 1 7 7v18a7 7 0 0 1-7 7H23l-9 7.2c-.8.6-2 .1-2-1V37h-2a7 7 0 0 1-7-7V12a7 7 0 0 1 7-7Z" fill="var(--logo, #0f6b63)" />
    <path d="m14.5 15.5 6 5.5-6 5.5" fill="none" stroke="#fff" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M25.5 27h8" stroke="#fff" strokeWidth="3.6" strokeLinecap="round" />
  </svg>
)
