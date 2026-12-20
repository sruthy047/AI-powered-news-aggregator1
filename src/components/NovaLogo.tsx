interface NovaLogoProps {
  className?: string;
}

export function NovaLogo({ className = 'w-9 h-9' }: NovaLogoProps) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="10" fill="#172554" />
      <ellipse
        cx="18"
        cy="18"
        rx="11.5"
        ry="5.2"
        transform="rotate(-32 18 18)"
        stroke="#93C5FD"
        strokeWidth="1.4"
      />
      <path
        d="M18 8L20.15 15.85L28 18L20.15 20.15L18 28L15.85 20.15L8 18L15.85 15.85L18 8Z"
        fill="#FFFFFF"
      />
      <circle cx="27.2" cy="10.2" r="2.2" fill="#2563EB" />
    </svg>
  );
}
