import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  server: { host: "127.0.0.1", port: 5180, strictPort: true },
  preview: { host: "127.0.0.1", port: 4180, strictPort: true },
  build: {
    sourcemap: true,
    target: "es2022",
    rollupOptions: {
      output: {
        // viem（とその依存）を vendor チャンクに分け、アプリ本体のチャンクを 500 kB 未満にする。
        // Vite 8（Rolldown）では manualChunks は互換用で非推奨のため、後継の codeSplitting.groups を使う。
        codeSplitting: {
          groups: [
            {
              name: "vendor-viem",
              test: /node_modules[\\/](viem|ox|abitype|@noble|@scure|isows|eventemitter3)[\\/]/,
            },
          ],
        },
      },
    },
  },
});
