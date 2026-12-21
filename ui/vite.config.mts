import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    license: { fileName: 'third-party-notices.md' },
    rollupOptions: {
      onwarn(warning, warn) {
        // This is a client-only bundle. Lucide also ships server-component hints.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' &&
            warning.id?.includes('lucide-react/') && warning.message.includes('use client')) return;
        warn(warning);
      },
    },
  },
});
