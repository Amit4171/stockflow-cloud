import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const apiTarget = process.env.API_URL || 'http://localhost:4000';

// The browser only ever talks to /api on its own origin; Vite forwards it to
// Express in development. In production Express serves the built files itself.
const server = {
  host: '0.0.0.0',
  port: 5173,
  allowedHosts: true,
  proxy: { '/api': { target: apiTarget, changeOrigin: true } },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: '/stockflow-cloud/',
  server,
  preview: { ...server, port: 4173 },
  build: {
    rollupOptions: {
      output: {
        // Function form so that packages the charts share with the rest of the
        // app (immer, reselect, use-sync-external-store...) are not pulled into
        // the charts chunk; otherwise every page would download recharts.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules\/(recharts|d3-[a-z-]+|victory-vendor|decimal\.js-light|recharts-scale|internmap)\//.test(id)) return 'charts';
          if (/node_modules\/(react|react-dom|react-router|scheduler|cookie|set-cookie-parser)\//.test(id)) return 'react';
          if (/node_modules\/(@reduxjs\/toolkit|react-redux|redux|redux-thunk|immer|reselect|use-sync-external-store)\//.test(id)) return 'state';
          return undefined;
        },
      },
    },
  },
});
