import type { MetadataRoute } from "next";

/**
 * Makes CareConnect installable ("Add to Home screen"). It opens on the
 * patient's home screen; signed out, the proxy sends that to sign-in, and
 * staff land in their own workspace from there. English only: a manifest
 * can't follow the NEXT_LOCALE cookie, and the app itself still opens in
 * the chosen language.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/patient",
    name: "CareConnect",
    short_name: "CareConnect",
    description: "Appointments, medicines and records for you and your family.",
    start_url: "/patient",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    // The app's background, so the splash screen blends into the first page.
    background_color: "#f3f6f9",
    // Navy: on a phone the workspace's navy bar sits right under the status bar.
    theme_color: "#0e2233",
    categories: ["health", "medical"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Today's medicines", url: "/patient#medicines", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Appointments", url: "/patient/appointments", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Find a doctor", url: "/directory", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
  };
}
