import "./globals.css";

import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";

import { Toaster } from "@/components/ui/toast";
import { ApiProvider } from "@/lib/api-context";
import { earlyScript } from "@/lib/early";

// The latin subsets of two weights each, preloaded; anything outside them (σ, arrows) comes
// from the system's fonts.
const sans = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2",
      weight: "400",
    },
    {
      path: "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2",
      weight: "500",
    },
  ],
  variable: "--font-plex-sans",
  display: "swap",
});
const mono = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
      weight: "400",
    },
    {
      path: "../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2",
      weight: "500",
    },
  ],
  variable: "--font-plex-mono",
  display: "swap",
  adjustFontFallback: false,
});

// Rendered per request, so UDESHI_API_URL is read when the server runs, not when it is built:
// one image works against any backend.
export const dynamic = "force-dynamic";

const TITLE = "Udeshi Markets";
const DESCRIPTION =
  "A simulated stock exchange you can watch and trade on: a C++ matching engine, algorithmic traders, and a live terminal.";

/** Where the terminal is served, for absolute links in the preview tags. */
function siteUrl(): URL {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return new URL(
    process.env.UDESHI_SITE_URL ??
      (vercel === undefined ? "http://localhost:3000" : `https://${vercel}`),
  );
}

// The icons and the preview image are files in this directory (icon.svg, apple-icon.png,
// opengraph-image.png), which Next.js links by itself.
export function generateMetadata(): Metadata {
  return {
    metadataBase: siteUrl(),
    title: { default: TITLE, template: `%s · ${TITLE}` },
    description: DESCRIPTION,
    applicationName: TITLE,
    openGraph: { type: "website", siteName: TITLE, title: TITLE, description: DESCRIPTION },
    twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
  };
}

export const viewport: Viewport = {
  themeColor: "#07090c",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const apiUrl = process.env.UDESHI_API_URL ?? "http://127.0.0.1:8000";
  return (
    // The inline script adds an attribute to it before React runs.
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <link rel="preconnect" href={apiUrl} crossOrigin="anonymous" />
        <script dangerouslySetInnerHTML={{ __html: earlyScript(apiUrl) }} />
      </head>
      <body>
        <ApiProvider baseUrl={apiUrl}>{children}</ApiProvider>
        <Toaster />
      </body>
    </html>
  );
}
