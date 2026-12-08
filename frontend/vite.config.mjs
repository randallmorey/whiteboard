import { defineConfig } from 'vite';
import { extensions, classicEmberSupport, ember } from '@embroider/vite';
import { babel } from '@rollup/plugin-babel';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  server: {
    // A pattern, as plain `/api` would also take a board called `api-ideas`.
    // `ws`, for each board's live changes (see `services/changes`).
    proxy: { '^/api/': { target: 'http://localhost:3000', ws: true } },
  },
  plugins: [
    tailwindcss(),
    classicEmberSupport(),
    ember(),
    // extra plugins here
    babel({
      babelHelpers: 'runtime',
      extensions,
    }),
  ],
});
