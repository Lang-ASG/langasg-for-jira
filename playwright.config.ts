import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:4183';
export default defineConfig({
  testDir: './e2e',
  reporter: 'list',
  use: { baseURL: url, browserName: 'chromium', viewport: { width: 1320, height: 910 } },
  webServer: {
    command: 'npm run build && npx vite preview ui --host 127.0.0.1 --port 4183 --strictPort',
    url,
  },
});
