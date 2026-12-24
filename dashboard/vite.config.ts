import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// The dashboard is served at /dashboard/ both by `npm run dev` and by the backend
// (backend/app/main.py serves dist/ after `npm run build`).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    base: '/dashboard/',
    plugins: [react()],
    server: {
      port: 5173,
      proxy: { '/api': env.BACKEND_URL || 'http://127.0.0.1:8765' },
    },
  };
});
