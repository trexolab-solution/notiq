# Notiq website

The React and Vite project here is separate from the desktop app. The Notiq website workflow publishes the pre-rendered files in `dist/` to GitHub Pages.

## Development

Use Node.js 22.12 or newer. Install the root dependencies first for TypeScript and the QR code generator.

```sh
bun install --frozen-lockfile
cd website
bun install --frozen-lockfile
npm run dev
```

Run `npm run build` in this directory to refresh the static pages and bundles in `../docs/`. Run `npm test` for the browser checks against the build at the project subpath. These use Chrome or a Chromium installation selected by `CHROME_PATH`. Use `npm run preview` for a local production preview.

## Content and releases

- Edit FAQ and product copy in `src/content.js`. Source images, the recording and verification files live in `../docs/`. The generated local `public/` folder mirrors them.
- Guide chapters come from `../src/config/guide.ts`. The build updates `guide-template.html` with the new bundle URLs. Run `node scripts/build-guide.mjs --check` from the repository root.
- Commit the source, guide template and updated static snapshot in `../docs/` together. Remove obsolete bundle hashes after checking references.
- Local and PR builds use `src/release.json`. To refresh it locally, run `npm run sync:release` in this directory, then build and test. Production always reads the latest stable GitHub release before building. Only the runner calls the API. The version, download links and structured data share one manifest. Android uses the permanent APK URL maintained by the mobile release script.

## Publishing

In Settings > Pages > Build and deployment, select **GitHub Actions** as the source. If the github-pages environment restricts deployments, allow the main branch and desktop release tags matching `v*`.

The **Notiq website** workflow builds and tests relevant pull requests without deploying. On site changes merged to main or desktop release events, it checks out main, validates all five desktop installers, runs the tests and deploys the resulting artifact. It does not commit generated files back to the repository.

If the latest release has missing, duplicate or incomplete assets, publication stops and the previous site stays online. After correcting the release, run **Actions > Notiq website > Run workflow** on main. This also works for initial publication or releases created by a bot that does not trigger workflows.
