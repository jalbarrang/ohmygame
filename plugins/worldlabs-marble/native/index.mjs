// World Labs Marble tools and commands. This runs in OhMyGame's extension host,
// a Node process for each project, so it holds the API key the media adapter
// never sees and can write the files an export produces.
//
// Tools answer the agent; the panel's commands answer the same handlers with
// the values the person typed. Both return `{ text }` holding JSON, so the agent
// reads a sentence-free payload and the page can `JSON.parse` the same string.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const API = "https://api.worldlabs.ai/marble/v1";
/** How long a generation and an export are given, in milliseconds. */
const GENERATE_MS = 20 * 60_000;
const EXPORT_MS = 45 * 60_000;
const POLL_MS = 5_000;
/** The splat resolutions Marble converts to PLY, highest fidelity first. */
const SPLAT_RESOLUTIONS = ["full_res", "500k", "150k", "100k"];

export function activate(context) {
  // Tools are named for the agent in snake_case; a command's `run.native` is camelCase.
  const register = (name, handler) => {
    context.registerTool(name, handler);
    context.registerCommand(
      name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
      handler,
    );
  };
  register("worlds", async (input, call) => listWorlds(call, input));
  register("world", async (input, call) => worldDetails(call, input));
  register("generate_world", async (input, call) => generateWorld(call, input));
  register("export_world", async (input, call) => exportWorld(context, call, input));
  register("delete_world", async (input, call) => deleteWorld(call, input));
}

/** A splat resolution Marble accepts; anything else asks for the full one. */
function splatResolution(value) {
  return SPLAT_RESOLUTIONS.includes(value) ? value : "full_res";
}

/**
 * The file one export request resolves to. A world keeps the meshes Marble has
 * already built, so those come back without paying for the same export twice;
 * a wait that gives up also re-checks the world, because the file often lands
 * after the operation looks unfinished.
 */
async function exportedUrl(call, id, request) {
  const kept = await keptUrl(call, id, request);
  if (kept) {
    call.progress("Marble already holds that file; reusing it…");
    return kept;
  }
  call.progress(
    `Asking World Labs for the ${request.asset_type === "splats" ? "Gaussian splats" : "mesh"}…`,
  );
  const started = await api(call, `/worlds/${encodeURIComponent(id)}:export`, {
    method: "POST",
    body: JSON.stringify(request),
  });
  if (typeof started?.response?.url === "string") return started.response.url;
  if (typeof started?.operation_id !== "string")
    throw new Error("World Labs started no export.");
  try {
    const done = await waitFor(call, started.operation_id, EXPORT_MS, "Exporting the world");
    if (typeof done.response?.url !== "string") throw new Error("World Labs exported no file.");
    return done.response.url;
  } catch (error) {
    const landed = await keptUrl(call, id, request);
    if (!landed) throw error;
    call.progress("The export finished after all; using the file Marble kept.");
    return landed;
  }
}

/** The URL a world already holds for this exact export, if any. */
async function keptUrl(call, id, request) {
  // Only meshes are kept on the world; a splat export is always a fresh conversion.
  if (request.asset_type !== "mesh") return undefined;
  const world = await api(call, `/worlds/${encodeURIComponent(id)}`).catch(() => undefined);
  const mesh = world?.assets?.mesh;
  const url =
    request.mesh_variant === "vertex_colored" ? mesh?.full_res_mesh_url : mesh?.hq_mesh_url;
  return typeof url === "string" ? url : undefined;
}

/** One Marble request, with the key this call was given. */
async function api(call, pathname, init = {}) {
  const key = call.configuration?.apiKey;
  if (typeof key !== "string" || !key.trim())
    throw new Error("Add the Marble API key in Settings → Providers.");
  const response = await fetch(`${API}${pathname}`, {
    ...init,
    headers: {
      "WLT-Api-Key": key,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!response.ok) throw new Error(marbleError(data, response.status));
  return data;
}

function marbleError(data, status) {
  const detail =
    typeof data?.detail === "string"
      ? data.detail
      : Array.isArray(data?.detail)
        ? data.detail.map((item) => item?.msg).filter(Boolean).join("; ")
        : data?.message;
  if (status === 402 || /insufficient/i.test(`${detail ?? ""}`))
    return "The Marble account has no credits. Add them at https://platform.worldlabs.ai/billing.";
  return typeof detail === "string" && detail.trim()
    ? detail
    : `World Labs answered with HTTP ${status}.`;
}

/** Polls one operation until it is done, saying where it is on the way. */
async function waitFor(call, id, limitMs, label) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    if (call.signal?.aborted) throw new Error(`${label} was stopped.`);
    const operation = await api(call, `/operations/${encodeURIComponent(id)}`);
    if (operation.error) throw new Error(marbleError(operation.error, 500));
    if (operation.done) return operation;
    if (Date.now() > deadline)
      throw new Error(`${label} did not finish in ${Math.round(limitMs / 60_000)} minutes.`);
    const status = operation.metadata?.progress?.description;
    call.progress(typeof status === "string" ? `${label}: ${status}` : label);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function listWorlds(call, input) {
  const limit = Math.min(Math.max(Number(input?.limit) || 20, 1), 100);
  // Marble lists with a POST body, not query parameters.
  const data = await api(call, "/worlds:list", {
    method: "POST",
    body: JSON.stringify({ page_size: limit, sort_by: "created_at" }),
  });
  const worlds = (data?.worlds ?? []).map(summarize);
  call.progress(`${worlds.length} world${worlds.length === 1 ? "" : "s"}`);
  return { text: JSON.stringify({ worlds }) };
}

async function worldDetails(call, input) {
  const id = requireId(input?.world_id);
  const world = await api(call, `/worlds/${encodeURIComponent(id)}`);
  return { text: JSON.stringify(summarize(world)) };
}

async function generateWorld(call, input) {
  const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw new Error("Say what the world should look like.");
  const model = typeof input?.model === "string" ? input.model : "marble-1.1";
  call.progress("Asking World Labs for a world…");
  const started = await api(call, "/worlds:generate", {
    method: "POST",
    body: JSON.stringify({
      model,
      permission: { public: false },
      ...(typeof input?.display_name === "string" && input.display_name.trim()
        ? { display_name: input.display_name.trim().slice(0, 64) }
        : {}),
      world_prompt: { type: "text", text_prompt: prompt },
    }),
  });
  const id = started?.operation_id;
  if (typeof id !== "string") throw new Error("World Labs started no operation.");
  const done = await waitFor(call, id, GENERATE_MS, "Building the world");
  const world = summarize(done.response ?? {});
  if (!world.world_id)
    throw new Error("World Labs finished without a world.");
  return { text: JSON.stringify(world) };
}

async function exportWorld(context, call, input) {
  const id = requireId(input?.world_id);
  const kind = input?.kind === "splats" ? "splats" : "mesh";
  const format = kind === "splats" ? "ply" : "glb";
  const resolution = kind === "splats" ? splatResolution(input?.resolution) : undefined;
  const request = {
    asset_type: kind,
    format,
    ...(kind === "splats"
      ? { resolution }
      : { mesh_variant: input?.mesh_variant === "vertex_colored" ? "vertex_colored" : "textured" }),
  };
  const url = await exportedUrl(call, id, request);
  call.progress("Downloading the file…");
  const file = await fetch(url);
  if (!file.ok) throw new Error(`The export could not be downloaded (HTTP ${file.status}).`);
  const bytes = Buffer.from(await file.arrayBuffer());
  // A truncated or substituted download is worth catching here: model-viewer
  // reports a broken GLB as an unreadable error far from this call.
  if (kind === "mesh" && (bytes.length < 12 || bytes.toString("latin1", 0, 4) !== "glTF"))
    throw new Error("World Labs sent something that is not a GLB. Run the export again.");
  if (kind === "splats" && bytes.length < 1024)
    throw new Error("World Labs sent an empty splat file. Run the export again.");
  const relative = path.posix.join(".ohmygame", "media", "worldlabs", `${id}-${kind}.${format}`);
  const folder = context.project?.folder;
  if (!folder) throw new Error("Open a project to import an exported world.");
  const destination = path.join(folder, ...relative.split("/"));
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, bytes);
  call.progress(`Saved ${relative}`);
  return {
    text: JSON.stringify({
      path: relative,
      bytes: bytes.length,
      kind,
      format,
      world_id: id,
      ...(resolution === undefined ? {} : { resolution }),
      ...(kind === "splats"
        ? { note: "Render this Gaussian splat in the game with a splat renderer such as Spark." }
        : { note: "This GLB can be added as a 3D model, or loaded by the game." }),
    }),
  };
}

async function deleteWorld(call, input) {
  const id = requireId(input?.world_id);
  await api(call, `/worlds/${encodeURIComponent(id)}`, { method: "DELETE" });
  call.progress(`Deleted ${id}`);
  return { text: JSON.stringify({ deleted: id }) };
}

function summarize(world) {
  const assets = world?.assets ?? {};
  return {
    world_id: world?.world_id,
    display_name: world?.display_name,
    model: world?.model,
    created_at: world?.created_at,
    caption: assets.caption ?? undefined,
    thumbnail_url: assets.thumbnail_url ?? undefined,
    viewer_url: world?.world_marble_url,
    mesh: {
      collider: assets.mesh?.collider_mesh_url ?? undefined,
      high_quality: assets.mesh?.hq_mesh_url ?? undefined,
      full_resolution: assets.mesh?.full_res_mesh_url ?? undefined,
    },
    // Marble keeps splats as SPZ, keyed by resolution ("100k", "500k", "full_res").
    splats: assets.splats?.spz_urls ?? undefined,
  };
}

function requireId(value) {
  if (typeof value !== "string" || !value.trim())
    throw new Error("Which world? Pass its world_id.");
  return value.trim();
}
