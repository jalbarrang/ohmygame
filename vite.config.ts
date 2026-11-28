import { readFileSync } from "node:fs";
import path from "node:path";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import react from "@vitejs/plugin-react";
import {
  defaultClientConditions,
  defaultServerConditions,
  defineConfig,
} from "vite";
import { parseChangelog } from "./src/shared/changelog.js";
import { canvasValidatorPlugin } from "./scripts/canvas-validator-plugin.js";

const packageJson = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as {
  name: string;
  version: string;
};
// Release builds upload hidden source maps to Sentry and delete them, so packages never ship them.
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __APP_CHANGELOG__: JSON.stringify(
      parseChangelog(
        readFileSync(new URL("./CHANGELOG.md", import.meta.url), "utf8"),
      ),
    ),
  },
  // Workspace packages resolve to their TypeScript sources in development.
  resolve: { conditions: ["ohmygame-source", ...defaultClientConditions] },
  ssr: {
    resolve: { conditions: ["ohmygame-source", ...defaultServerConditions] },
  },
  plugins: [
    canvasValidatorPlugin(),
    react(),
    sentryAuthToken
      ? sentryVitePlugin({
          org: "whitetower-hk-limited",
          project: "ohmygame",
          authToken: sentryAuthToken,
          telemetry: false,
          // Matches the release @sentry/electron reports by default.
          release: {
            name: `${packageJson.name}@${packageJson.version}`,
            inject: false,
          },
          sourcemaps: { filesToDeleteAfterUpload: ["dist/renderer/**/*.map"] },
        })
      : undefined,
  ],
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    sourcemap: sentryAuthToken ? "hidden" : false,
    rolldownOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        webGameHost: path.resolve(import.meta.dirname, "web-game-host.html"),
        gameRecorder: path.resolve(import.meta.dirname, "game-recorder.html"),
      },
    },
  },
  optimizeDeps: {
    // Only a lazy import reaches model-viewer, so the startup scan misses it and the mid-session re-optimize can leave the dev server answering 504.
    include: ["@google/model-viewer"],
  },
  server: {
    strictPort: true,
    watch: { ignored: ["**/.data/**", "**/dist/**"] },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:43110",
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});
