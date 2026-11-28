---
name: ohmygame-worldlabs-marble
description: Bring a World Labs Marble world into a game — list worlds, export a mesh GLB or Gaussian splats, and render either one.
---

# Marble worlds in a game

The `worldlabs` plugin talks to World Labs Marble, which turns a written scene
into a 3D world. Use it when a game needs a real place: a temple, a street, a
forest clearing, a room.

## See what exists first

Call `worldlabs_worlds` before generating anything. The account may already
hold a world that fits; each entry carries `world_id`, `display_name`,
`viewer_url`, `thumbnail_url` and whatever files Marble has (`mesh.high_quality`,
`splats`). `worldlabs_world` describes one in full.

## Make one

`worldlabs_generate_world` with a `prompt` describing the space: its geometry,
light, materials and mood. It waits about five minutes and returns the new
world. `marble-1.1-plus` sizes bigger outdoor spaces.

## Bring it into the project

`worldlabs_export_world` with `{ world_id, kind }`:

- `kind: "mesh"` writes a GLB to `.ohmygame/media/worldlabs/<world_id>-mesh.glb`.
  The app can show it, and the canvas can hold it as a 3D model node. A textured
  mesh needs the Marble Pro plan and can take up to an hour; `vertex_colored` is
  the alternative.
- `kind: "splats"` writes a PLY to `.ohmygame/media/worldlabs/<world_id>-splats.ply`.
  This is the highest-fidelity form of a Marble world. The app's own model
  preview cannot draw splats, so render them in the game.

## Rendering splats in a web game

Marble splats are Gaussian splats, not meshes. Render them with
[Spark](https://sparkjs.dev) (`npm install @sparkjsdev/spark three`):

```js
import * as THREE from "three";
import { SplatMesh } from "@sparkjsdev/spark";

const splats = new SplatMesh({ url: "assets/world.ply" });
splats.position.set(0, 0, 0);
scene.add(splats);
```

Copy the PLY out of `.ohmygame/media/worldlabs/` into the game's own assets
folder before building, so the shipped game carries it. Keep one splat per
scene: many splats at once cost memory.

## Before you delete

`worldlabs_delete_world` removes a world from the account for good. Export the
files the project keeps first, and ask the person before deleting.
