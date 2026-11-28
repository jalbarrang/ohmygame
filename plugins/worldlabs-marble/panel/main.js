// The worlds panel. It asks the plugin's own commands for everything, so the
// API key stays in the extension host and never reaches this page.

import { connect } from "/_ohmygame/plugin-ui.js";

const host = await connect();
const list = document.getElementById("worlds");
const empty = document.getElementById("empty");
const status = document.getElementById("status");
const log = document.getElementById("log");

/** Runs one of the plugin's commands and returns what it answered. */
async function run(command, input) {
  const result = await host.request("command.run", { command, input });
  return parse(result);
}

/** Commands answer `{ text }` holding JSON; a plain sentence is kept as `{ message }`. */
function parse(result) {
  const text = typeof result?.text === "string" ? result.text : undefined;
  if (!text) return result ?? {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function say(message) {
  status.hidden = false;
  status.textContent = message;
}

function note(message) {
  // omg-log keeps its lines in a `text` field, appended by its own newlines.
  log.text = log.text ? `${log.text}\n${message}` : message;
}

function clear() {
  list.replaceChildren();
  empty.hidden = true;
}

async function refresh() {
  say("Reading your worlds…");
  try {
    const data = await run("list-worlds", { limit: 50 });
    clear();
    const worlds = Array.isArray(data.worlds) ? data.worlds : [];
    empty.hidden = worlds.length > 0;
    for (const world of worlds) list.append(row(world));
    say(`${worlds.length} world${worlds.length === 1 ? "" : "s"}`);
    // Thumbnails arrive after the list, so a slow one never holds up the rows.
    for (const item of list.children) void thumbnail(item);
  } catch (error) {
    say(`Could not read the worlds: ${message(error)}`);
  }
}

/** Fills a row's leading slot with the world's picture, when it has one. */
async function thumbnail(item) {
  const url = item.dataset.thumbnail;
  if (!url) return;
  const picture = await pictureUrl(url).catch(() => undefined);
  if (!picture) return;
  const image = document.createElement("omg-image");
  image.setAttribute("src", picture);
  image.setAttribute("fit", "cover");
  image.setAttribute("ratio", "1");
  image.slot = "leading";
  item.prepend(image);
}

/** A thumbnail's bytes as a blob address; `net.fetch` gives binary only when asked. */
async function pictureUrl(url) {
  const answer = await host.request("net.fetch", { url, binary: true });
  if (!answer.base64) return undefined;
  const type = answer.headers?.["content-type"] ?? "image/webp";
  const bytes = Uint8Array.from(atob(answer.base64), (c) => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type }));
}

function row(world) {
  const name = world.display_name || world.world_id;
  const item = document.createElement("omg-list-item");
  item.setAttribute("heading", name);
  item.setAttribute("description", world.caption || world.model || "");
  if (world.thumbnail_url) item.dataset.thumbnail = world.thumbnail_url;

  const actions = document.createElement("omg-stack");
  actions.slot = "actions";

  actions.append(
    button("Mesh to project", "primary", () => exportWorld(world, "mesh")),
    button("Splats to project", "secondary", () => exportWorld(world, "splats")),
  );
  if (world.viewer_url) {
    const open = document.createElement("omg-button");
    open.setAttribute("variant", "ghost");
    open.textContent = "Open in Marble";
    open.addEventListener("click", () =>
      host.request("browser.open", { url: world.viewer_url }).catch((error) =>
        say(message(error)),
      ),
    );
    actions.append(open);
  }

  const remove = button("Delete", "danger", async () => {
    const agreed = await host.request("ui.confirm", {
      title: `Delete ${name}?`,
      message: "The world is removed from your Marble account. This cannot be undone.",
      confirmLabel: "Delete",
    });
    if (!agreed) return;
    say(`Deleting ${name}…`);
    try {
      await run("delete-world", { world_id: world.world_id });
      note(`Deleted ${name}`);
      await refresh();
    } catch (error) {
      say(`Could not delete it: ${message(error)}`);
    }
  });
  actions.append(remove);

  item.append(actions);
  return item;
}

function button(label, variant, onClick) {
  const element = document.createElement("omg-button");
  element.setAttribute("variant", variant);
  element.textContent = label;
  element.addEventListener("click", () => void onClick());
  return element;
}

async function exportWorld(world, kind) {
  const name = world.display_name || world.world_id;
  say(`Exporting the ${kind === "mesh" ? "mesh" : "splats"} of ${name}… this can take a while`);
  try {
    const result = await run("export-world", { world_id: world.world_id, kind });
    if (result.path) note(`Saved ${result.path} (${Math.round((result.bytes ?? 0) / 1024 / 1024)} MB)`);
    say(
      kind === "mesh"
        ? "Saved. Add it to the canvas as a 3D model, or ask the agent to place it."
        : "Saved. Ask the agent to render it in the game with a splat renderer.",
    );
  } catch (error) {
    say(`The export failed: ${message(error)}`);
  }
}

async function generate() {
  const prompt = document.getElementById("prompt").value?.trim();
  const name = document.getElementById("name").value?.trim();
  if (!prompt) return say("Say what the place looks like first.");
  say("Building it. A world takes about five minutes…");
  try {
    const world = await run("generate-world", {
      prompt,
      ...(name ? { display_name: name } : {}),
    });
    if (world.world_id) {
      note(`Built ${world.display_name || world.world_id}`);
      await refresh();
    } else say(world.message ?? "World Labs finished without a world.");
  } catch (error) {
    say(`Could not build it: ${message(error)}`);
  }
}

function message(error) {
  return error instanceof Error ? error.message : String(error);
}

document.getElementById("refresh").addEventListener("click", () => void refresh());
document.getElementById("generate").addEventListener("click", () => void generate());
await refresh();
