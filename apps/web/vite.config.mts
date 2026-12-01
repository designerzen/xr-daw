import { defineConfig } from "vite";
import { iwsdkDev } from "@iwsdk/vite-plugin-dev";
import { viteStaticCopy } from "vite-plugin-static-copy";

export default defineConfig({
  plugins: [
    iwsdkDev(),
    viteStaticCopy({
      targets: [
        {
          src: "src/assets/midi/*.mid",
          dest: "assets/midi",
          rename: { stripBase: true },
        },
      ],
    }),
  ],
  base: "./",
  server: { host: "0.0.0.0", port: 8081, open: false },
  build: {
    target: "esnext",
    rollupOptions: {
      preserveEntrySignatures: "strict",
      input: { app: "index.html", "xr-daw": "src/app/component.ts" },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "xr-daw" ? "xr-daw.js" : "assets/[name]-[hash].js",
        manualChunks: (id) =>
          id.replaceAll("\\", "/").endsWith("/app/asset-url.ts")
            ? "asset-base"
            : undefined,
      },
    },
  },
  resolve: {
    dedupe: [
      "three",
      "@pmndrs/uikit",
      "@pmndrs/uikit-horizon",
      "@pmndrs/uikit-lucide",
    ],
  },
  optimizeDeps: {
    exclude: ["@babylonjs/havok"],
    esbuildOptions: { target: "esnext" },
  },
});
