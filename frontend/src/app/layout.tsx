import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./workspace.css";

export const metadata: Metadata = {
  title: "Sonuum | WAV inspection",
  icons: { icon: { url: "/sound.svg", type: "image/svg+xml", sizes: "any" } },
  description: "Inspect the levels and quiet edges of a WAV recording on your device.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
