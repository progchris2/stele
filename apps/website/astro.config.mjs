import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

const target = 'http://127.0.0.1:4545';
export default defineConfig({
  site: process.env.SITE_URL || undefined,
  // Astro checks paths before Vite proxies extensionless API requests in dev.
  trailingSlash: 'ignore',
  devToolbar: { enabled: false },
  vite: {
    server: {
      fs: { allow: ['.', '../playground/src', '../../packages/create-stele/src', '../../packages/create-stele/package.json'] },
      proxy: {
        '^/api/(hello/|users/|messages$|openapi\\.json$)': target,
        '/health/': target,
      },
    },
  },
  integrations: [
    starlight({
      title: 'Stele',
      description: 'Stele 1.0.1 · TypeScript HTTP framework for Bun',
      favicon: '/favicon.svg',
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
          items: ['getting-started', 'first-api', 'architecture', 'cli', 'playground'] },
        { label: 'Build an API', translations: { fr: 'Construire une API' },
          items: ['routing', 'services', 'validation', 'middleware', 'errors', 'configuration'] },
        { label: 'Test and deploy', translations: { fr: 'Tester et déployer' },
          items: ['testing', 'openapi', 'deployment', 'examples', 'benchmarks'] },
        { label: 'Reference', translations: { fr: 'Référence' },
          items: ['api', 'migration', 'changelog'] },
      ],
    }),
  ],
});
