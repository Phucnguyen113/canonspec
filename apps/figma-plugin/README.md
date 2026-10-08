# Screen-spec (Figma plugin)

Push Figma frames into X-Frame-Spec and keep them up to date, from inside Figma. Design:
`docs/superpowers/specs/2026-10-02-figma-plugin-sync-design.md`.

## Build

```bash
pnpm --filter @screen-spec/figma-plugin build                       # talks to http://localhost:3000
FIGMA_PLUGIN_SERVER_URL=https://<domain>/screen-spec pnpm --filter @screen-spec/figma-plugin build
pnpm --filter @screen-spec/figma-plugin watch                       # rebuild on change
```

Output: `dist/manifest.json`, `dist/code.js`, `dist/ui.html`, and `dist/version.json`.

### Version

The build prints and records `<version> (<buildId>)`, e.g. `1.0.0 (da3b1f40)`:

- `version` is `package.json`'s, bumped by hand for people to read.
- `buildId` is a hash of the built files (`scripts/build-info.mjs`), so it changes with every code
  change, a change in `@screen-spec/shared`, or a different `FIGMA_PLUGIN_SERVER_URL`, even when
  nobody bumps `version`. Same inputs give the same id.

`dist/version.json` holds both plus `builtAt`. The app reads it on every request, so a rebuild on
the server shows up without restarting the app:

- *Settings → API keys* shows the latest version and a **Download plugin** button
  (`/api/figma-plugin/download`, signed-in users only), which zips `manifest.json`, `code.js` and
  `ui.html` into one folder. It reads the dist next to `apps/web` (`FIGMA_PLUGIN_DIST_DIR` overrides
  it, for tests).
- `/api/plugin/me` returns it as `latestPlugin`. A running plugin whose own `buildId` differs shows
  a banner linking to that page; the plugin's footer always shows the version it is running.

## Deploy

The plugin uploads a frame's PNG (scale 2) and layer tree in one request: 5-15 MB for a long page.
The app caps the PNG at 25 MB and refuses any request over 30 MB (Content-Length) with 413 before
reading the body. nginx's default `client_max_body_size` is 1 MB, so add a more specific location
**above** `location /screen-spec/` on the server:

```nginx
location /screen-spec/api/plugin/ {
    client_max_body_size 30m;
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}
```

Only the plugin needs the larger limit, which is why it is not raised for the whole app. Without
this block uploads fail with `413 Request Entity Too Large` from nginx. Then build against the
production URL (base path included). Users then download it from *Settings → API keys*:

```bash
FIGMA_PLUGIN_SERVER_URL=https://<domain>/screen-spec pnpm --filter @screen-spec/figma-plugin build
```

## Install (development plugin, desktop app only)

1. Figma **desktop**, open any design file.
2. *Plugins → Development → Import plugin from manifest…* and pick `manifest.json`: the unzipped
   download from *Settings → API keys*, or `apps/figma-plugin/dist/manifest.json` in a checkout.
   To update, replace the files in the same folder; Figma loads them the next time the plugin runs.
3. Run *Plugins → Development → Screen-spec → Sync frames*.

The plugin has a second menu command, *Dev: snapshot node ids*, see below.

Development plugins cannot be imported in Figma on the web. For web use, publish it as a private
organization plugin (Figma: *Publish → Private to organization*); Figma documents that the
"only admin-approved plugins" setting does not apply to private plugins.

## First run

1. In the app, *Settings → API keys*, create a key.
2. In the plugin, enter the server URL (base path included, e.g. `https://<domain>/screen-spec`)
   and the key. Both are stored on this machine only (`figma.clientStorage`).
3. Pick the project. The plugin remembers it per Figma file.

## Use

- **Selection**: select frames on the canvas. New frames get a row: *New screen* (code and name
  prefilled from the frame name, e.g. `[Ad_L_001] Login` → `Ad_L_001` / `Login`) or an existing
  screen. *Push* sends them one by one.
- **In this file**: every frame of this file that is a design in the project, with its status:
  *In sync* (*Update image* can still re-push the image, since some visual edits such as corner
  radius or rotation are not detected), *Visual change* (only the image is out of date, use *Update image*), *Content change*
  (anchors may move, the plugin shows a preview, then *Confirm update*), *Unknown* (imported by
  link or never hashed, preview, then update once to start tracking), *Missing from file*.

## Dev: node-id measurement

*Plugins → Development → Screen-spec → Dev: snapshot node ids* is a measurement tool, not
part of normal use. Select a frame and run it once for a baseline, change the frame, run it again:
the plugin reports which node ids were kept, moved, renamed, added or removed. The full procedure
is Task 10 Step 7 in `docs/superpowers/plans/2026-10-02-figma-plugin-sync.md`.

## Manual test checklist

Run before each release, against a local server and a scratch copy of a real file:

- [ ] Wrong key → back to the key screen with an error; reviewer key → "role cannot sync" banner.
- [ ] Push one frame as a new screen; push one into an existing screen; push the same frame
      again into that screen → it moves to *In this file* instead of failing silently.
- [ ] Select a layer deep inside a screen → the row is the whole screen, not the inner frame.
- [ ] Edit a text → *Content change* + preview; confirm → web app shows the new background.
- [ ] Change only a colour → *Visual change*; *Update image* skips the preview.
- [ ] Hide a layer that has an anchor → preview says "1 will go stale".
- [ ] Click *Update from Figma* in the web app between the plugin's preview and confirm →
      plugin shows "Someone updated this design meanwhile" and a fresh preview.
- [ ] Approved screen → "Reopen it in the app first".
- [ ] Very long frame (> 8000 px tall) → "too large to export" without uploading.
- [ ] Run in Dev Mode with a view-only seat → overview and push still work.
- [ ] Update the same design twice in one session (the row must not stay on "Working…").

## To verify (open questions from the spec)

- [ ] Figma accepts `http://localhost:3000` in `allowedDomains` for the default (local) build. If
      not, build with `FIGMA_PLUGIN_SERVER_URL` set or move localhost to `devAllowedDomains` only.
- [ ] A development plugin is not blocked when the org enables "only admin-approved plugins".
- [ ] `figma.fileKey` is available to the development plugin (`enablePrivatePluginApi: true`).
- [ ] `exportAsync` works in Dev Mode for a view-only user. If Dev Mode does not list the
      plugin, add `"capabilities": ["inspect"]` to `manifest.template.json` and retest.
- [x] ~~`crypto.subtle` is available in the plugin UI iframe~~ — it is NOT (not a secure context); hashing now uses pure-JS `@noble/hashes`.
- [ ] The real maximum export size; replace `MAX_EXPORT_SIDE` (16 000 px) in `src/logic.ts`.
- [ ] A manifest `id` that is not Figma-issued is accepted for import; publishing replaces it.
