import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { modelsPlugin } from './src/server/models';
import { talkPlugin } from './src/server/talk-inbox';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  server: {
    host: '127.0.0.1', port: 5183, strictPort: true,
    // models/ holds thousands of images that other tools rewrite (pipeline, backups). Watching them
    // crashed the server with EBUSY while a backup was being copied; the models middleware reads
    // them per request, so nothing there needs a watcher.
    // tests/ is not served either (a copy written there crashed it the same way on 12/15).
    // public/ is served, but a picture copied there crashed it as well (12/24): restart the server after adding a file.
    watch: { ignored: ['**/models/**', '**/public/**', '**/toolkit/**', '**/.venv/**', '**/tests/**', '**/backup/**'] },
  },
  plugins: [react(), modelsPlugin(root), talkPlugin(root)],
  test: { include: ['tests/**/*.test.ts'] },
});
