import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { resolve } from 'node:path';

// Two formats from one config, per phase-05/phase-06: 'es' is what apps/web imports
// (mountSpecViewer as a normal module); 'iife' is what Phase 6's self-contained HTML
// export embeds as an inline <script> (needs a global, no module system available there).
// Same source, same build -- avoids a second hand-maintained viewer implementation.
export default defineConfig({
  plugins: [preact()],
  build: {
    outDir: 'dist',
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'SpecViewer',
      formats: ['es', 'iife'],
      fileName: (format) => (format === 'es' ? 'viewer.js' : 'viewer.iife.js'),
    },
  },
});
