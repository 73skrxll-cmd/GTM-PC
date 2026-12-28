import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig(({ command }) => ({
  plugins: [react(), { name: 'development-csp', transformIndexHtml: html => command === 'serve' ? html.replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/, '') : html }],
  // Electron Builder writes LICENSES.chromium.html while assembling an EXE.
  // Its temporary files must not reload a running UI test or preview.
  server: { watch: { ignored: ['**/release/**'] } },
  base: './'
}));
