"use client";

import { motion } from "framer-motion";
import { useEffect, useState } from "react";

type Props = {
  history: boolean;
  busy: boolean;
  navigate: (history: boolean) => void;
};

export default function StudioBar({ history, busy, navigate }: Props) {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    function syncTheme() {
      let value = system.matches;
      try {
        const saved = localStorage.getItem("sonuum-theme");
        if (saved) value = saved === "dark";
      } catch {
        // Private browsing may block access to preferences.
      }
      document.documentElement.dataset.theme = value ? "dark" : "light";
      setDark(value);
    }
    syncTheme();
    system.addEventListener("change", syncTheme);
    return () => system.removeEventListener("change", syncTheme);
  }, []);

  function toggleTheme() {
    const theme = dark ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    setDark(!dark);
    try {
      localStorage.setItem("sonuum-theme", theme);
    } catch {
      // The selected theme still applies for the current session.
    }
  }

  return (
    <header className="app-header">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <i /><i /><i /><i /><i /><i /><i />
        </span>
        Sonuum
      </div>
      <nav aria-label="Workspace">
        {["Studio", "History"].map((name) => {
          const next = name === "History";
          const active = history === next;
          return (
            <button key={name} type="button" disabled={busy} aria-current={active ? "page" : undefined}
              onClick={() => navigate(next)}>
              {active && <motion.span className="selection" layoutId="view"
                transition={{ type: "spring", stiffness: 440, damping: 38 }} />}
              {name}
            </button>
          );
        })}
      </nav>
      <button type="button" className="theme" onClick={toggleTheme}
        aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}>
        <svg key={String(dark)} width="20" height="20" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          {dark ? <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5" />
          </> : <path d="M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z" />}
        </svg>
      </button>
    </header>
  );
}
