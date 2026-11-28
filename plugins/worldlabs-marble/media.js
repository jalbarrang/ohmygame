// World Labs Marble adapter: a text prompt becomes a world, and the world's
// high-quality mesh comes back as a GLB. Two long waits run here: the world
// takes about five minutes, its mesh export up to an hour, so each step polls
// its own operation and the task says which step it is on.

const API = "https://api.worldlabs.ai/marble/v1";

export default {
  "3d": {
    async start(input, host) {
      const world_prompt = { type: "text", text_prompt: input.prompt };
      const response = await host.submit(
        "generate",
        `${API}/worlds:generate`,
        {
          method: "POST",
          auth: true,
          json: {
            model: input.modelData?.model ?? "marble-1.1",
            permission: { public: false },
            world_prompt,
          },
        },
      );
      const data = await response.json().catch(() => undefined);
      if (!response.ok) return { error: failure(data, response.status) };
      if (!data || typeof data.operation_id !== "string")
        return { error: "World Labs started no operation for this request." };
      return {
        task: {
          stage: "generate",
          operation: data.operation_id,
          // The person's choice of texture decides which mesh export to ask for.
          textured: input.texture !== false,
        },
      };
    },

    async check(task, host) {
      const operation = await readOperation(host, task.operation);
      if (operation.error) return { error: operation.error };
      if (!operation.done) return { task, retryAfter: 10 };

      if (task.stage === "export") {
        const url = operation.response?.url;
        if (typeof url !== "string")
          return { error: "World Labs finished the mesh without a file." };
        return { outputs: [{ url }] };
      }

      const worldId =
        operation.response?.world_id ?? operation.metadata?.world_id;
      if (typeof worldId !== "string")
        return { error: "World Labs finished without a world." };
      // A world that already carries its mesh needs no export, and costs none.
      const existing = operation.response?.assets?.mesh?.hq_mesh_url;
      if (typeof existing === "string") return { outputs: [{ url: existing }] };

      const exported = await host.submit(
        "export",
        `${API}/worlds/${encodeURIComponent(worldId)}:export`,
        {
          method: "POST",
          auth: true,
          json: {
            asset_type: "mesh",
            format: "glb",
            mesh_variant: task.textured ? "textured" : "vertex_colored",
          },
        },
      );
      const data = await exported.json().catch(() => undefined);
      if (!exported.ok) return { error: failure(data, exported.status) };
      // Splat exports answer at once; a mesh export is an operation to poll.
      if (data && typeof data.url === "string")
        return { outputs: [{ url: data.url }] };
      if (!data || typeof data.operation_id !== "string")
        return { error: "World Labs started no mesh export for this world." };
      return {
        task: { ...task, stage: "export", operation: data.operation_id },
        retryAfter: 30,
      };
    },
  },
};

/** One operation's state, or an error the person can read. */
async function readOperation(host, id) {
  const response = await host.fetch(
    `${API}/operations/${encodeURIComponent(id)}`,
    { method: "GET", auth: true },
  );
  const data = await response.json().catch(() => undefined);
  if (!response.ok) return { error: failure(data, response.status) };
  if (!data) return { error: "World Labs sent an operation that cannot be read." };
  if (data.error) {
    const message =
      typeof data.error === "object" && data.error !== null
        ? data.error.message
        : data.error;
    return { error: readable(message) };
  }
  return data;
}

function failure(data, status) {
  const detail =
    typeof data === "object" && data !== null
      ? (data.detail ?? data.message ?? data.error)
      : undefined;
  const message =
    typeof detail === "string"
      ? detail
      : typeof detail === "object" && detail !== null
        ? detail.message
        : undefined;
  return readable(message) ?? `World Labs answered with HTTP ${status}.`;
}

function readable(message) {
  if (typeof message !== "string" || !message.trim()) return undefined;
  if (/insufficient/i.test(message) && /credit/i.test(message))
    return "The World Labs account has no credits. Add them at https://platform.worldlabs.ai/billing.";
  return message.slice(0, 1000);
}
