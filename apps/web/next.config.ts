import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {
  // Workspace packages ship raw TS (no build step of their own) — Next
  // needs to transpile them itself rather than treating them as pre-built.
  transpilePackages: ["@careconnect/shared-types", "@careconnect/validation"],
  // In development Next prints each Server Function call with its
  // arguments: notes, messages, patient details. No patient data in logs,
  // even a dev terminal (apps/*/.env can point at the hosted database).
  logging: { serverFunctions: false },
  async headers() {
    return [
      {
        // The browser checks for a new service worker on each visit; never
        // let a cache hand it the old one.
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
  experimental: {
    serverActions: {
      // Default is 1MB, too small for the vault upload form (a single phone
      // photo of a prescription routinely runs 2-8MB) — this Server Action
      // is the only multipart upload in the app. Matches the API's own
      // FileInterceptor limit in vault.controller.ts; keep both in sync.
      bodySizeLimit: "10mb",
    },
  },
};

export default withNextIntl(nextConfig);
