import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, resolve, sep } from 'node:path';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import { optimizeCss, optimizeImports } from 'carbon-preprocess-svelte';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { visualizer } from 'rollup-plugin-visualizer';

const crossOriginIsolationAssets = (): Plugin => ({
  name: 'cross-origin-isolation-assets',
  configurePreviewServer(server) {
    server.middlewares.use((_req, res, next) => {
      res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      next();
    });
  }
});

const TEST_DATASET_CONTENT_TYPES: Record<string, string> = {
  '.csv': 'text/csv; charset=utf-8',
  '.geojson': 'application/geo+json',
  '.gpx': 'application/gpx+xml',
  '.json': 'application/json',
  '.kml': 'application/vnd.google-earth.kml+xml',
  '.kmz': 'application/vnd.google-earth.kmz',
  '.txt': 'text/plain; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip'
};

const serveTestDatasets = (basePath: string): Plugin => ({
  name: 'serve-test-datasets',
  apply: 'serve',
  configureServer(server) {
    const normalizedBasePath = basePath
      ? `/${basePath.replace(/^\/+|\/+$/g, '')}`
      : '';
    const routePrefixes = [
      '/tests-datasets/',
      ...(normalizedBasePath ? [`${normalizedBasePath}/tests-datasets/`] : [])
    ];
    const root = realpathSync(resolve(process.cwd(), 'tests-datasets'));

    server.middlewares.use((request, response, next) => {
      if (!request.url || !['GET', 'HEAD'].includes(request.method ?? '')) {
        next();
        return;
      }

      let pathname: string;
      try {
        pathname = decodeURIComponent(
          new URL(request.url, 'http://localhost').pathname
        );
      } catch {
        next();
        return;
      }
      const routePrefix = routePrefixes.find((prefix) =>
        pathname.startsWith(prefix)
      );
      if (!routePrefix) {
        next();
        return;
      }

      try {
        const filePath = realpathSync(
          resolve(root, pathname.slice(routePrefix.length))
        );
        if (
          !filePath.startsWith(`${root}${sep}`) ||
          !statSync(filePath).isFile()
        ) {
          next();
          return;
        }

        const stats = statSync(filePath);
        response.statusCode = 200;
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Content-Length', stats.size);
        response.setHeader(
          'Content-Type',
          TEST_DATASET_CONTENT_TYPES[extname(filePath).toLowerCase()] ??
            'application/octet-stream'
        );
        if (request.method === 'HEAD') {
          response.end();
          return;
        }

        createReadStream(filePath)
          .on('error', (error) => response.destroy(error))
          .pipe(response);
      } catch {
        next();
      }
    });
  }
});

const dropWoffFallback = (): Plugin => ({
  name: 'drop-woff-fallback',
  apply: 'build',
  generateBundle(_options, bundle) {
    const woffFallbackPattern =
      /,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g;
    for (const [fileName, asset] of Object.entries(bundle)) {
      if (asset.type !== 'asset') continue;
      if (fileName.endsWith('.woff')) {
        delete bundle[fileName];
        continue;
      }
      if (fileName.endsWith('.css')) {
        const original =
          typeof asset.source === 'string'
            ? asset.source
            : new TextDecoder().decode(asset.source as Uint8Array);
        const next = original.replace(woffFallbackPattern, '');
        if (next !== original) {
          asset.source = next;
        }
      }
    }
  }
});

// Carbon's `css/all.css` ships @font-face for IBM Plex (Sans/Mono/Serif) pointing at the
// IBM CDN (1.www.s81c.com). Plex Sans is self-hosted via @fontsource (see fonts.css); Plex
// Mono (used by the data-paste textarea) and Serif (unused) fall back to the system
// monospace/serif stacks Carbon already declares. Dropping every CDN @font-face keeps the
// app offline-capable (PWA), removes ~28 third-party requests at cold start, and stops
// leaking the client IP to IBM — including while the user is pasting their own data.
const dropCarbonCdnFonts = (): Plugin => ({
  name: 'drop-carbon-cdn-fonts',
  apply: 'build',
  generateBundle(_options, bundle) {
    const cdnFontFace = /@font-face\s*\{[^{}]*s81c\.com[^{}]*\}/g;
    for (const [fileName, asset] of Object.entries(bundle)) {
      if (asset.type !== 'asset' || !fileName.endsWith('.css')) continue;
      const original =
        typeof asset.source === 'string'
          ? asset.source
          : new TextDecoder().decode(asset.source as Uint8Array);
      const next = original.replace(cdnFontFace, '');
      if (next !== original) {
        asset.source = next;
      }
    }
  }
});

const BASEMAP_ATTRIBUTES_PATH = 'basemaps/all-basemaps-attributes.parquet';

// CI checks run on a sparse checkout without the basemap parquets; their build
// is never deployed, so a time-based revision is enough there.
const contentRevision = (staticPath: string): string => {
  const filePath = resolve(process.cwd(), 'static', staticPath);
  if (!existsSync(filePath)) return `${Date.now()}`;
  return createHash('sha256')
    .update(readFileSync(filePath))
    .digest('hex')
    .slice(0, 16);
};

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const verifyServiceWorkerPrecache = (basePath: string): Plugin => ({
  name: 'verify-sw-precache',
  apply: 'build',
  buildApp: {
    // SvelteKit writes build/ with the adapter in its own post buildApp hook,
    // which runs first because sveltekit() comes earlier in the plugin list:
    // only then can the Service Worker that ships be checked.
    order: 'post',
    async handler() {
      const swPath = resolve(process.cwd(), 'build/sw.js');
      if (!existsSync(swPath)) {
        throw new Error(
          `[verify-sw-precache] ${swPath} is missing; refusing to ship without a Service Worker. Check where VitePWA writes it.`
        );
      }
      const navigationFallbackUrl = basePath ? `${basePath}/` : '/';
      const requiredPrecacheUrls = [
        navigationFallbackUrl,
        `${basePath}/basemaps/all-basemaps-metadata.json`,
        `${basePath}/basemaps/projection-presets.json`,
        `${basePath}/basemaps/style-presets.json`,
        `${basePath}/${BASEMAP_ATTRIBUTES_PATH}`
      ];
      const content = readFileSync(swPath, 'utf8');
      const missingPrecacheUrls = requiredPrecacheUrls.filter(
        (url) =>
          !new RegExp(`["']?url["']?:["']${escapeRegExp(url)}["']`).test(
            content
          )
      );
      if (missingPrecacheUrls.length > 0) {
        throw new Error(
          `[verify-sw-precache] ${swPath} does not precache ${missingPrecacheUrls.join(', ')}; refusing to ship a broken Service Worker. Check VitePWA injectManifest.globPatterns and additionalManifestEntries.`
        );
      }
      if (!/_app\/immutable\//.test(content)) {
        throw new Error(
          `[verify-sw-precache] ${swPath} precaches no _app/immutable file; VitePWA globbed the wrong directory. Check its outDir.`
        );
      }
    }
  }
});

// The agent API (docs/API_AGENTS.md) is for development only: whatever
// imported it, a build that still contains its name fails here.
const AGENT_API_MARKER = 'khartis-agent-api';

const verifyNoAgentApi = (): Plugin => ({
  name: 'verify-no-agent-api',
  apply: 'build',
  buildApp: {
    // Like verify-sw-precache: once the adapter has written build/.
    order: 'post',
    async handler() {
      const buildDir = resolve(process.cwd(), 'build');
      if (!existsSync(buildDir)) {
        throw new Error(
          `[verify-no-agent-api] ${buildDir} is missing; refusing to ship a build that was not checked.`
        );
      }
      const leaks = readdirSync(buildDir, {
        encoding: 'utf8',
        recursive: true
      }).filter(
        (file) =>
          /\.(?:m?js|html)$/.test(file) &&
          readFileSync(resolve(buildDir, file), 'utf8').includes(
            AGENT_API_MARKER
          )
      );
      if (leaks.length > 0) {
        throw new Error(
          `[verify-no-agent-api] The agent API is for development only, and this build ships it in ${leaks.join(', ')}. Load it behind import.meta.env.DEV, as src/hooks.client.ts does.`
        );
      }
    }
  }
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const basePath = env.BASE_PATH || '';

  return {
    css: {
      preprocessorOptions: {
        scss: {
          loadPaths: ['node_modules'],
          quietDeps: true,
          silenceDeprecations: [
            'import',
            'global-builtin',
            'color-functions',
            'slash-div',
            'if-function'
          ]
        }
      }
    },
    server: {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless'
      }
    },
    build: {
      target: 'esnext',
      chunkSizeWarningLimit: 3000,
      reportCompressedSize: false,
      sourcemap: mode !== 'production',
      rolldownOptions: {
        checks: {
          pluginTimings: false
        }
      }
    },
    optimizeDeps: {
      include: [
        '@duckdb/duckdb-wasm',
        'maplibre-gl',
        '@deck.gl/core',
        '@deck.gl/layers',
        'apache-arrow',
        // Imported by the dev Service Worker, which registers after the first
        // render: discovered then, they would reload the whole page.
        'workbox-cacheable-response',
        'workbox-core',
        'workbox-expiration',
        'workbox-precaching',
        'workbox-routing',
        'workbox-strategies'
      ],
      exclude: ['parquet-wasm', '@sqlite.org/sqlite-wasm']
    },
    plugins: [
      process.env.ANALYZE === 'true' &&
        visualizer({
          filename: 'bundle-stats.html',
          gzipSize: true,
          brotliSize: true,
          template: 'treemap'
        }),
      serveTestDatasets(basePath),
      sveltekit({
        preprocess: [
          vitePreprocess(),
          optimizeImports(),
          // button-native and icon-button-native build these classes from
          // their props at runtime, where prop-aware pruning cannot read them.
          optimizeCss({ safelist: [/^\.bx--btn--/] })
        ],
        // SvelteKit 3 no longer generates $lib. The rewrite to the #lib subpath
        // import touches every feature, so it waits for the open branches.
        alias: { $lib: 'src/lib' },
        adapter: adapter({
          pages: 'build',
          assets: 'build',
          fallback: 'index.html',
          // CI only checks that the build succeeds; a deployed build keeps the
          // Brotli and gzip sidecars, which deploy-local.mjs requires.
          precompress: process.env.KHARTIS_SKIP_PRECOMPRESS !== 'true',
          strict: true
        }),
        paths: {
          // SvelteKit rejects a base path that does not start with "/".
          base: basePath as '' | `/${string}`,
          relative: false
        },
        version: {
          ...(env.VITE_APP_VERSION ? { name: env.VITE_APP_VERSION } : {}),
          pollInterval: 5 * 60 * 1000
        }
      }),
      paraglideVitePlugin({
        project: './project.inlang',
        outdir: './src/lib/paraglide',
        // `pnpm check` compiles the same outdir through the CLI, whose
        // default layout is message-modules: the plugin writes the same files.
        outputStructure: 'message-modules',
        emitTsDeclarations: true
      }),
      crossOriginIsolationAssets(),
      dropWoffFallback(),
      dropCarbonCdnFonts(),
      verifyServiceWorkerPrecache(basePath),
      verifyNoAgentApi(),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        // SvelteKit 3 builds the client as a Vite environment, so the default
        // outDir is the top-level dist/. The client output is what the adapter
        // copies into build/, and what the precache manifest must list.
        outDir: '.svelte-kit/output/client',
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon-180x180.png',
          'maskable-icon-512x512.png'
        ],
        registerType: 'prompt',
        injectRegister: false,
        devOptions: {
          enabled: true,
          type: 'module'
        },
        injectManifest: {
          globPatterns: ['**/*.{js,css,html}', 'manifest.webmanifest'],
          globIgnores: [
            '**/node_modules/**/*',
            'basemaps/**',
            'screenshots/**',
            'duckdb-extensions/**'
          ],
          additionalManifestEntries: [
            {
              url: basePath ? `${basePath}/` : '/',
              revision: `${Date.now()}`
            },
            {
              url: `${basePath}/basemaps/all-basemaps-metadata.json`,
              revision: `${Date.now()}`
            },
            {
              url: `${basePath}/basemaps/projection-presets.json`,
              revision: `${Date.now()}`
            },
            {
              url: `${basePath}/basemaps/style-presets.json`,
              revision: `${Date.now()}`
            },
            {
              url: `${basePath}/${BASEMAP_ATTRIBUTES_PATH}`,
              revision: contentRevision(BASEMAP_ATTRIBUTES_PATH)
            }
          ],
          maximumFileSizeToCacheInBytes: 10 * 1024 * 1024
        },
        manifest: {
          id: basePath ? `${basePath}/` : '/',
          name: 'Khartis',
          short_name: 'KH',
          display: 'standalone',
          display_override: [
            'window-controls-overlay',
            'standalone',
            'browser'
          ],
          theme_color: '#ffffff',
          background_color: '#ffffff',
          start_url: `${basePath}/?standalone=true`,
          scope: `${basePath}/`,
          lang: 'fr',
          orientation: 'portrait',
          categories: ['productivity', 'education', 'graphics'],
          description:
            'Khartis est un outil simple de créations de cartes thématiques. Projections paramétrables - géoréférencement automatique. Un projet open source de Sciences Po - Atelier de cartographie',
          screenshots: [
            {
              src: `${basePath}/screenshots/welcome.png`,
              sizes: '1280x720',
              type: 'image/png',
              form_factor: 'wide',
              label: 'Accueil et démarrage de Khartis'
            },
            {
              src: `${basePath}/screenshots/visualization.png`,
              sizes: '1280x720',
              type: 'image/png',
              form_factor: 'wide',
              label: 'Configuration des visualisations'
            },
            {
              src: `${basePath}/screenshots/styling.png`,
              sizes: '1280x720',
              type: 'image/png',
              form_factor: 'wide',
              label: 'Personnalisation de la carte'
            }
          ],
          icons: [
            {
              src: `${basePath}/pwa-64x64.png`,
              sizes: '64x64',
              type: 'image/png'
            },
            {
              src: `${basePath}/pwa-192x192.png`,
              sizes: '192x192',
              type: 'image/png'
            },
            {
              src: `${basePath}/pwa-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any'
            },
            {
              src: `${basePath}/maskable-icon-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable'
            }
          ]
        }
      })
    ],
    // Web Worker configuration
    worker: {
      format: 'es' as const,
      rollupOptions: {
        output: {
          entryFileNames: 'assets/[name]-[hash].worker.js'
        }
      }
    },
    test: {
      projects: [
        {
          extends: './vite.config.ts',
          plugins: [svelteTesting()],
          test: {
            name: 'client',
            // A file that needs a DOM opts in with `// @vitest-environment jsdom`:
            // creating jsdom for every file cost more than the tests themselves.
            environment: 'node',
            clearMocks: true,
            include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
            exclude: ['src/lib/server/**'],
            setupFiles: ['./vitest-setup-client.ts']
          }
        },
        {
          extends: './vite.config.ts',
          test: {
            name: 'server',
            environment: 'node',
            include: [
              'tests/pipeline/**/*.{test,spec}.{js,ts}',
              'tests/duckdb/**/*.{test,spec}.{js,ts}'
            ],
            exclude: ['tests/**/tmp-*.{test,spec}.{js,ts}'],
            setupFiles: ['./vitest-setup-server.ts'],
            globalSetup: ['./vitest-global-setup-server.ts'],
            pool: 'forks'
          }
        }
      ]
    }
  };
});
