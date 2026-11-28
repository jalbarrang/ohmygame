// fal.ai adapter: every request goes on fal's queue, which answers with a
// request id and two URLs to poll. The vendor's model id is the queue path, so
// `input.model` is the whole request URL, and the manifest's `data` says how a
// model's own fields are shaped.

const QUEUE = "https://queue.fal.run";
/** Pixels a request aims for, by the resolution the person picked. */
const AREA = { "512": 512 * 512, "1K": 1024 * 1024, "2K": 2048 * 1152 };

export default {
  image: {
    async start(input, host) {
      const body = {
        prompt: input.prompt,
        // OhMyGame takes one image per request.
        num_images: 1,
        output_format: "png",
        ...(input.modelData?.size === "aspect"
          ? { aspect_ratio: input.aspectRatio }
          : { image_size: size(input.aspectRatio, input.resolution) }),
      };
      const reference = input.references?.[0];
      if (reference) body.image_url = dataUrl(reference);
      return enqueue(input.model, body, host);
    },
    async check(task, host) {
      return poll(task, host, (payload) => {
        const image = payload?.images?.[0]?.url;
        return typeof image === "string" ? [{ url: image }] : undefined;
      });
    },
    cancel(task, host) {
      return cancel(task, host);
    },
  },

  video: {
    async start(input, host) {
      const seconds = Number(input.duration) || 5;
      const body = {
        prompt: input.prompt,
        duration:
          input.modelData?.duration === "seconds-s" ? `${seconds}s` : `${seconds}`,
        aspect_ratio: input.aspectRatio,
        ...(input.modelData?.audio ? { generate_audio: true } : {}),
        ...(input.resolution === "1080p" ? { resolution: "1080p" } : {}),
      };
      return enqueue(input.model, body, host);
    },
    async check(task, host) {
      return poll(task, host, (payload) => {
        const video = payload?.video?.url;
        return typeof video === "string" ? [{ url: video }] : undefined;
      });
    },
    cancel(task, host) {
      return cancel(task, host);
    },
  },

  "3d": {
    async start(input, host) {
      const body = {
        prompt: input.prompt,
        // glTF is the only format OhMyGame stores, and the one it can show.
        geometry_file_format: "glb",
        quality: quality(input.targetPolycount),
        material: input.texture === false ? "Shaded" : "PBR",
        tier: "Regular",
      };
      return enqueue(input.model, body, host);
    },
    async check(task, host) {
      return poll(task, host, (payload) => {
        const mesh = payload?.model_mesh?.url;
        return typeof mesh === "string" ? [{ url: mesh }] : undefined;
      });
    },
    cancel(task, host) {
      return cancel(task, host);
    },
  },
};

/** Puts one request on the queue; the paid step, so the host keeps its receipt. */
async function enqueue(endpoint, body, host) {
  const response = await host.submit("generate", `${QUEUE}/${endpoint}`, {
    method: "POST",
    auth: true,
    json: body,
  });
  const data = await json(response);
  if (!response.ok) return { error: failure(data, response.status) };
  if (!data || typeof data.status_url !== "string" || typeof data.response_url !== "string")
    return { error: "fal queued the request but sent no way to follow it." };
  return {
    task: {
      status: data.status_url,
      result: data.response_url,
      ...(typeof data.cancel_url === "string" ? { cancel: data.cancel_url } : {}),
    },
  };
}

/** One status check, then the result itself once fal says it finished. */
async function poll(task, host, outputs) {
  const status = await host.fetch(task.status, { method: "GET", auth: true });
  const state = await json(status);
  if (!status.ok) return { error: failure(state, status.status) };
  if (!state || typeof state.status !== "string")
    return { error: "fal sent a status that cannot be read." };
  if (state.status !== "COMPLETED")
    return { task, retryAfter: state.status === "IN_QUEUE" ? 5 : 3 };
  const url = typeof state.response_url === "string" ? state.response_url : task.result;
  const result = await host.fetch(url, { method: "GET", auth: true });
  const payload = await json(result);
  if (!result.ok) return { error: failure(payload, result.status) };
  const found = outputs(payload);
  return found ? { outputs: found } : { error: "fal finished without a file." };
}

async function cancel(task, host) {
  if (typeof task.cancel !== "string") return;
  await host.fetch(task.cancel, { method: "PUT", auth: true }).catch(() => {});
}

async function json(response) {
  return response.json().catch(() => undefined);
}

/** fal answers errors as `{ detail }`, a message or a list of them. */
function failure(data, status) {
  const detail =
    typeof data === "object" && data !== null ? data.detail ?? data.error : undefined;
  const message =
    typeof detail === "string"
      ? detail
      : Array.isArray(detail)
        ? detail
            .map((item) => (typeof item === "string" ? item : item?.msg))
            .filter((item) => typeof item === "string")
            .join("; ")
        : typeof detail === "object" && detail !== null
          ? detail.message
          : undefined;
  if (/exhausted balance|balance is too low|insufficient/i.test(`${message ?? ""}`))
    return "The fal account has no balance. Add funds at https://fal.ai/dashboard/billing.";
  return typeof message === "string" && message.trim()
    ? message.slice(0, 1000)
    : `fal answered with HTTP ${status}.`;
}

/** A pixel size from the ratio and resolution, on the multiples of 16 fal prefers. */
function size(aspectRatio, resolution) {
  const [w, h] = String(aspectRatio).split(":").map(Number);
  const area = AREA[resolution] ?? AREA["1K"];
  const ratio = w > 0 && h > 0 ? w / h : 1;
  const round = (value) =>
    Math.min(1536, Math.max(256, Math.round(value / 16) * 16));
  return { width: round(Math.sqrt(area * ratio)), height: round(Math.sqrt(area / ratio)) };
}

function dataUrl(reference) {
  return `data:${reference.mediaType};base64,${reference.base64}`;
}

/** Rodin has detail tiers rather than a triangle count. */
function quality(polycount) {
  if (!Number.isFinite(polycount) || polycount <= 0) return "medium";
  if (polycount < 80000) return "low";
  if (polycount > 200000) return "high";
  return "medium";
}
