# Uthana

A 3D processing provider for [OhMyGame](https://ohmygame.ai): pick animations on
a 3D model, and [Uthana](https://uthana.com) writes each motion from a prompt and
retargets it to that model.

## What it needs

- An Uthana API key from <https://uthana.com/app/account>, on an API-enabled
  plan, pasted in **Settings → Providers → Uthana**.
- A rigged or riggable character: Uthana auto-rigs the model it is given, which
  uses one of the account's monthly character slots.

## How it works

Uthana's API is GraphQL at `https://uthana.com/graphql`, and it accepts the key
as the `apikey` query parameter — the only form OhMyGame's `media.auth` can
add to both its JSON requests and the motion downloads.

1. **The animation picker** lists 34 written actions (`walking`, `waving`,
   `swinging a sword`, …). Each choice is one text-to-motion request, so the
   list needs no network and browsing costs nothing.
2. **`start`** uploads the model as an Uthana character with `create_character`
   (GraphQL multipart, `auto_rig: true`), then asks `create_text_to_motion` for
   each chosen action. The character is named after the model's content hash, so
   animating the same model again reuses it instead of spending another slot.
   Both are paid steps and go through `host.submit`.
3. **`check`** waits on `motion_download_allowed` while Uthana rigs the
   character, then hands back one retargeted GLB per motion.

## Limits

- A provider that only processes 3D models has no generation models, so it needs
  this repository's change that lets `media["3d"].models` be left out. An
  unmodified build rejects such a manifest.
- The key travels in the query string, as Uthana documents. It is redacted from
  the plugin's log, but a proxy on the way would see it.
- Motion downloads are fetched with the key (`{ url, auth: true }` output, API
  2.30), so they need a daemon that understands that form.
- Character uploads are capped by Uthana at 30 MB and the account's monthly
  character allowance; the animation result replaces the animated model's file.
- Only the `animate` operation is declared; Uthana's video-to-motion, stitching
  and locomotion APIs are not wired up.

## Checks

```sh
bun run plugin:check plugins/uthana
```

Install it in the app from this folder (**Settings → Plugins → Add plugin**,
then **Development**).
