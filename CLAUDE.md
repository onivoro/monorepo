# CLAUDE.md

Nx monorepo of publishable `@onivoro/*` libraries, grouped by runtime: `libs/server` (NestJS), `libs/browser` (React), `libs/isomorphic` (both). Project names follow `lib-<runtime>-<name>` (e.g. `lib-server-common`). Packages that are run rather than imported live in `apps/<runtime>/<name>` (e.g. `apps/mcp/microsoft-graph`, project `app-mcp-microsoft-graph`) and are built, versioned and published the same way.

## Commands

```bash
npm run fmt                  # format everything (the pre-commit hook formats staged files)
npm run test                 # all unit tests
npm run smoke:nest11         # build the MCP libs, serve their protected-resource routes on Nest 11 and check their OpenAPI document
npx nx test {project}
npx nx build {project}
npx nx run-many -t build
```

## Updating

The readme files for each package must be meticulously verified for accuracy before a push.

## Releasing

All libraries release together at one version. Run on a clean `main`; see `readme.md` for details.

```bash
npm run release:minor    # or release:patch / release:major: version, commit, tag, build
npm run release:push     # push main and the release tag; the tag makes .github/workflows/publish.yml publish
```

Publishing uses npm trusted publishing from the `npm-publish` environment, which only `v*` tags (admin-only) can use. Keep `publish.yml`'s split intact: `build` installs with `--ignore-scripts` and has no `id-token`; `publish` installs nothing. Pin actions to full commit SHAs. New packages need a one-time manual bootstrap before CI can publish them; see "Adding a package" in `readme.md`.

`nx release version` commits and tags on its own (`release.version.git` in `nx.json`), so never commit or tag a release by hand.

## React code in apps/browser/

- Use `@mui/material` and `@mui/icons-material`, not other component or icon libraries.
- Style with the `sx` prop or MUI's theme and `styled` API. No styled-components, Tailwind, other CSS-in-JS, or stylesheet CSS rules.
- Never set `color` or `backgroundColor` in `sx`, including pseudo states; use theme palette variants.
- State: Redux Toolkit (`createSlice`, `createAsyncThunk`, `configureStore`). No RTK Query, and no other state libraries or Context for global state unless asked.
- Name `useContext` results `const [foo, fooAs] = useContext('whatever');`.
