import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import playground from "../playground/package.json" with { type: "json" };

const local = process.env.STELE_LOCAL === '1';
const target = 'http://127.0.0.1:4545';
export default defineConfig({
  output: 'static',
  site: local ? undefined : 'https://progchris2.github.io',
  base: local ? '/' : '/stele/',
  outDir: local ? './dist-local' : './dist',
  cacheDir: local ? './node_modules/.astro-local' : './node_modules/.astro',
  // Astro checks paths before Vite proxies extensionless API requests in dev.
  trailingSlash: 'ignore',
  devToolbar: { enabled: false },
  vite: {
    ssr: { noExternal: ['create-stele'] },
    server: {
      fs: { allow: ['.', '../playground/src', '../playground/package.json'] },
      proxy: local ? {
        '^/api/(hello/|users/|messages$|openapi\\.json$)': target,
        '/health/': target,
      } : undefined,
    },
  },
  integrations: [
    starlight({
      title: 'Stele',
      description: 'Stele Core ' + playground.dependencies['stele-core'] + ' · TypeScript HTTP framework for Bun',
      favicon: '/stele.svg',
      locales: {
        root: { label: 'English', lang: 'en' },
        fr: { label: 'Français', lang: 'fr' },
      },
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/progchris2/stele' }],
      components: {
        Header: './src/components/SiteHeader.astro',
        Hero: './src/components/SiteHero.astro',
      },
      customCss: ['./src/styles/site.css'],
      sidebar: [
        { label: 'Start here', translations: { fr: 'Premiers pas' },
          items: ['getting-started', 'first-api', 'architecture', 'patterns', 'cli', 'persistence', 'examples', 'view', ...(local ? ['playground'] : [])] },
        { label: 'Build an API', translations: { fr: 'Construire une API' },
          items: ['routing', 'services', 'validation', 'middleware', 'errors', 'configuration'] },
        { label: 'Test and deploy', translations: { fr: 'Tester et déployer' },
          items: ['testing', 'openapi', 'deployment', 'benchmarks'] },
        { label: 'Reference', translations: { fr: 'Référence' },
          items: ['why-stele', 'api', 'limits', 'migration', 'changelog'] },
      ],
    }),
  ],
});
