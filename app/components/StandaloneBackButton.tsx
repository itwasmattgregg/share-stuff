import { useLocation, useNavigate } from "@remix-run/react";
import { useEffect, useState } from "react";

function isInstalledApp() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    // Older iOS versions only report home screen apps this way.
    ("standalone" in navigator && navigator.standalone === true)
  );
}

/** The router numbers the history entries it creates; 0 is where we came in. */
function canGoBack() {
  return (window.history.state?.idx ?? 0) > 0;
}

/**
 * An installed app has no browser toolbar, and iPhones have no system back
 * button either. Hidden for mouse users, whose app window has its own.
 */
export default function StandaloneBackButton() {
  const location = useLocation();
  const navigate = useNavigate();
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    setIsVisible(isInstalledApp() && canGoBack());
  }, [location.key]);

  if (!isVisible) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={() => navigate(-1)}
      className="-ml-3 hidden min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-neutral-700 hover:bg-neutral-100 touch:flex"
      aria-label="Back"
    >
      <svg
        className="h-6 w-6"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M15 19l-7-7 7-7"
        />
      </svg>
    </button>
  );
}
