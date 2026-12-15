const PluginIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    width="2em"
    height="2em"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {/* Open rounded image frame */}
    <path d="M14.5 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-7.5" />
    {/* Sun */}
    <circle cx="8.5" cy="9.5" r="2" />
    {/* Mountain */}
    <path d="M3.9 20.1 10.6 13.4a1.3 1.3 0 0 1 1.8 0l6.7 6.7" />
    {/* Four-point sparkle */}
    <path d="M18.5 2.5c.3 2.2 1.3 3.2 3.5 3.5-2.2.3-3.2 1.3-3.5 3.5-.3-2.2-1.3-3.2-3.5-3.5 2.2-.3 3.2-1.3 3.5-3.5Z" />
  </svg>
);

export { PluginIcon };
