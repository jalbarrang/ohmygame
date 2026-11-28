# World Labs Marble

A [World Labs Marble](https://marble.worldlabs.ai) provider for
[OhMyGame](https://ohmygame.ai), in three parts:

- **A 3D provider.** A prompt becomes a world, and the world is exported as a
  GLB mesh for the canvas.
- **Agent tools.** `worldlabs_worlds`, `worldlabs_world`,
  `worldlabs_generate_world`, `worldlabs_export_world` and
  `worldlabs_delete_world`, so the agent can browse the account, build a world,
  pull its mesh or Gaussian splats into the project, and tidy up.
- **A panel.** *World Labs worlds* lists the account's worlds, exports either
  file into the project, opens a world in Marble, and builds a new one.

A Skill (`ohmygame-worldlabs-marble`) tells the agent what to do with the files:
a mesh for the canvas, splats for the game, rendered with
[Spark](https://sparkjs.dev).

## What it needs

- A Marble API key from <https://platform.worldlabs.ai/api-keys>, pasted in
  **Settings → Providers → World Labs Marble**.
- Credits, and the Pro plan for high-quality textured mesh export.
- The app's plugin API 2.35 or newer for the panel and the tool/command split.

## How it works

`media.js` is the media adapter: it submits `worlds:generate`, polls the
operation, then asks for a `:export` with `format: "glb"` and polls that too.
Both paid calls go through `host.submit`, so a lost response is never paid for
twice.

`native/index.mjs` runs in the app's extension host, where it sees the API key
the adapter never gets. It answers the tools for the agent and the commands the
panel runs, and writes an exported file into the project at
`.ohmygame/media/worldlabs/<world_id>-mesh.glb` or `-splats.ply`.

Marble lists worlds with a POST body (`/worlds:list`), not query parameters.

## The panel

`panel/main.js` asks the plugin's own commands for everything — it never holds
the key and never calls the API itself. The page's tools come from
`@ohmygame/plugin-ui` version 1.

## Limits

- Marble is discontinued on 8 January 2027, and new accounts can no longer be
  created. This plugin is for accounts that already have a key.
- High-quality meshes arrive at 100–200 MB. This repository's local build
  raises the GLB cap from 100 MB to 320 MB
  (`src/daemon/plugin-media-providers.ts`); an unmodified build rejects them.
- The app's own 3D preview draws GLB only. Gaussian splats are useful for the
  game, not for the canvas, which is why the Skill hands the agent a renderer.
- Marble takes prompts, not pictures, so the models declare the `text`
  operation only.

## Checks

```sh
bun run plugin:check plugins/worldlabs-marble
```

Install it in the app from this folder (**Settings → Plugins → Add plugin**,
then **Development**). Nothing here is bundled into the app build.
