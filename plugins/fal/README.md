# fal.ai

A provider for [OhMyGame](https://ohmygame.ai) that brings
[fal.ai](https://fal.ai)'s hosted models to the canvas and the agent:

| Kind  | Models                                                   |
| ----- | -------------------------------------------------------- |
| Image | FLUX.1 dev, FLUX 1.1 Pro Ultra (the second redraws a subject from a picture) |
| Video | Kling 2.0 Master (5 or 10 s), Veo 3 (4–8 s, with sound)   |
| 3D    | Hyper3D Rodin (a textured GLB from a prompt)              |

Audio is not declared yet; add a `media.audio.models` section when you want it.

## What it needs

A fal API key from <https://fal.ai/dashboard/keys>, pasted in **Settings →
Providers → fal.ai**. The adapter never sees the key: the app adds
`Authorization: Key <key>` to the requests fal accepts. Every generation is
billed by fal.

## How it works

fal runs everything through one queue (`https://queue.fal.run`). The vendor's
model id is the queue path, so `input.model` is the whole endpoint:

1. `start` submits the request with `host.submit`, which keeps a receipt, and
   stores the `status_url`, `response_url` and `cancel_url` fal answers with.
2. `check` reads the status. `IN_QUEUE` and `IN_PROGRESS` wait; `COMPLETED`
   fetches the result and hands back the file.
3. `cancel` calls fal's own cancel URL when the person stops the work.

The manifest's `data` says how each model's fields are shaped:
`{ size: "pixels" }` sends a width and height worked out from the ratio and
resolution, `{ size: "aspect" }` sends the ratio alone, `{ duration: "seconds" }`
or `{ duration: "seconds-s" }` says how fal spells a duration.

## Limits

- Image generation is `recoverable`, so it needs OhMyGame's plugin API 2.29 or
  newer and produces one image per request.
- Rodin has detail tiers, not a triangle count: the polycount the canvas offers
  is mapped to `low`, `medium` or `high`.
- Results must arrive from `fal.media` or `v3.fal.media`; a new CDN host needs
  adding to `capabilities.network`.
- Some endpoints take a picture as a data URL. FLUX 1.1 Pro Ultra is declared
  with one reference for that; endpoints that reject a data URL report fal's
  own error.

## Checks

```sh
bun run plugin:check plugins/fal
```

Install it in the app from this folder (**Settings → Plugins → Add plugin**,
then **Development**). Nothing here is bundled into the app build.
