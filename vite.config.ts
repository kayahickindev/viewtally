import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { vercelConfig } from "./scripts/build/vercel-crons";

// Nitro's vercel preset writes .vercel/output (Build Output API), which Vercel
// deploys as-is. Set NITRO_PRESET to target another host locally.
export default defineConfig({
  server: { host: "::", port: 8080 },
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "react/jsx-runtime",
      "react/jsx-dev-runtime",
      "@tanstack/react-query",
      "@tanstack/query-core",
    ],
  },
  plugins: [
    tailwindcss(),
    tsConfigPaths({ projects: ["./tsconfig.json"] }),
    tanstackStart({
      // A client `files` list replaces the plugin's default (`**/*.server.*`)
      // rather than adding to it, so the default is listed again here: every
      // server module in this repo is named *.server.ts.
      importProtection: {
        behavior: "error",
        client: { files: ["**/*.server.*", "**/server/**"], specifiers: ["server-only"] },
      },
    }),
    nitro({
      preset: process.env.NITRO_PRESET || "vercel",
      // Vercel cron, only with TRACKING_WARM_CRON=1 at build time: Vercel's
      // Hobby plan rejects a deployment with a per-minute cron. Vercel sends
      // `Authorization: Bearer $CRON_SECRET`; the route rejects anything else.
      // tracking-warm: any data version nobody warmed is warm within a minute.
      // On another host, call the route from any cron.
      vercel: { config: vercelConfig() },
    }),
    viteReact(),
  ],
});
