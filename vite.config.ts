import { defineConfig } from 'vite';

// Build label shown on the phone and in the glasses menu, so you can tell which version is running.
const stamp = new Date().toISOString().slice(5, 16).replace('T', ' ');

export default defineConfig({
  base: './',
  server: { host: true, port: 5173 },
  define: { __BUILD__: JSON.stringify(`${process.env.GITHUB_SHA?.slice(0, 7) ?? 'dev'} · ${stamp} UTC`) },
});
