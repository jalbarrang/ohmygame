// Uthana adapter: text becomes a motion, and the motion is retargeted to the
// model being animated. Its API is GraphQL, and its key may ride in the query
// string, so `media.auth` appends `apikey` to every request the adapter marks.
//
// The animation picker lists prompts rather than an existing catalogue: each
// chosen action is one text-to-motion request. Animating a model needs it
// rigged, so the model's GLB is uploaded as a Uthana character, named after its
// content hash so a second animation of the same model reuses it instead of
// spending another character slot.

const GRAPHQL = "https://uthana.com/graphql";
const MOTION_FILES = "https://uthana.com/motion/file/motion_viewer";

/** What the picker offers; each id is the prompt sent to Uthana. */
const MOTIONS = [
  ["idle", "Idle"],
  ["idle breathing", "Idle breathing"],
  ["walking", "Walking"],
  ["walking slowly", "Walking slowly"],
  ["running", "Running"],
  ["sprinting", "Sprinting"],
  ["sneaking", "Sneaking"],
  ["crouch walking", "Crouch walking"],
  ["jumping", "Jumping"],
  ["falling", "Falling"],
  ["landing", "Landing"],
  ["strafe left", "Strafe left"],
  ["strafe right", "Strafe right"],
  ["turning around", "Turning around"],
  ["climbing a ladder", "Climbing a ladder"],
  ["swimming", "Swimming"],
  ["sitting down", "Sitting down"],
  ["standing up", "Standing up"],
  ["lying down", "Lying down"],
  ["waving", "Waving"],
  ["saluting", "Saluting"],
  ["clapping", "Clapping"],
  ["cheering", "Cheering"],
  ["shrugging", "Shrugging"],
  ["pointing forward", "Pointing forward"],
  ["punching", "Punching"],
  ["kicking", "Kicking"],
  ["swinging a sword", "Swinging a sword"],
  ["throwing an object", "Throwing an object"],
  ["picking up an object", "Picking up an object"],
  ["pushing a heavy object", "Pushing a heavy object"],
  ["digging", "Digging"],
  ["hammering", "Hammering"],
  ["dancing", "Dancing"],
];

const CREATE_CHARACTER = `mutation CreateCharacter($file: Upload!, $name: String!, $auto_rig: Boolean) {
  create_character(file: $file, name: $name, auto_rig: $auto_rig) {
    character { id }
  }
}`;

const CREATE_MOTION = `mutation CreateMotion($prompt: String!) {
  create_text_to_motion(prompt: $prompt) { motion { id } }
}`;

const DOWNLOAD_ALLOWED = `query Allowed($character_id: String, $motion_id: String) {
  motion_download_allowed(character_id: $character_id, motion_id: $motion_id) {
    allowed
    reason
  }
}`;

const CHARACTERS = `query Characters { characters { id name } }`;

export default {
  "3d": {
    /** The picker's list; no network, so browsing never costs anything. */
    async actions() {
      return {
        actions: MOTIONS.map(([id, name]) => ({ id, name, category: "Uthana" })),
      };
    },

    async start(input, host) {
      const character = await ensureCharacter(input.source, host);
      if (character.error) return { error: character.error };
      const motions = [];
      for (const [index, action] of (input.actionIds ?? []).entries()) {
        const answer = await host.submit("motion-" + index, GRAPHQL, {
          method: "POST",
          auth: true,
          json: { query: CREATE_MOTION, variables: { prompt: String(action) } },
        });
        const data = await json(answer);
        const id = data?.data?.create_text_to_motion?.motion?.id;
        if (!answer.ok || typeof id !== "string")
          return { error: failure(data, answer.status, "Uthana made no motion for this animation.") };
        motions.push(id);
      }
      if (!motions.length) return { error: "Choose at least one animation." };
      return { task: { character: character.id, motions } };
    },

    /** Downloading is what retargets, and it waits until the rig is ready. */
    async check(task, host) {
      for (const motion of task.motions ?? []) {
        const answer = await query(host, DOWNLOAD_ALLOWED, {
          character_id: task.character,
          motion_id: motion,
        });
        if (!answer.ok) return { error: answer.error };
        const verdict = answer.motion_download_allowed ?? {};
        if (verdict.allowed !== true) {
          // Rigging runs in the background; a refusal with no reason is final.
          if (verdict.reason && !/rig|ready|progress|queue/i.test(verdict.reason))
            return { error: verdict.reason };
          return { task, retryAfter: 10 };
        }
      }
      return {
        outputs: (task.motions ?? []).map((motion) => ({
          url: `${MOTION_FILES}/${encodeURIComponent(task.character)}/${encodeURIComponent(motion)}/glb/motion.glb`,
          // Uthana serves motion files only to its key, which media.auth adds.
          auth: true,
        })),
      };
    },
  },
};

/** The uploaded model as a Uthana character, reused when its content was seen before. */
async function ensureCharacter(source, host) {
  if (!source || typeof source.file !== "string")
    return { error: "Uthana needs the animated model's file." };
  // The handle is a hash of the model's bytes, so it names the same model every time.
  const name = "ohmygame-" + source.file.slice(0, 16);
  const listed = await query(host, CHARACTERS, {});
  if (listed.ok && Array.isArray(listed.characters)) {
    const existing = listed.characters.find((entry) => entry?.name === name);
    if (existing && typeof existing.id === "string")
      return { id: existing.id };
  }
  const answer = await host.submit("character", GRAPHQL, {
    method: "POST",
    auth: true,
    multipart: [
      {
        name: "operations",
        value: JSON.stringify({
          query: CREATE_CHARACTER,
          variables: { file: null, name, auto_rig: true },
        }),
      },
      { name: "map", value: JSON.stringify({ 0: ["variables.file"] }) },
      { name: "0", file: source.file, filename: "character.glb" },
    ],
  });
  const data = await json(answer);
  const id = data?.data?.create_character?.character?.id;
  if (!answer.ok || typeof id !== "string")
    return {
      error: failure(
        data,
        answer.status,
        "Uthana could not read the model. It animates characters up to 30 MB with auto-rigging.",
      ),
    };
  return { id };
}

/** One query or mutation; the answer's fields, or the reason it failed. */
async function query(host, document, variables) {
  const answer = await host.fetch(GRAPHQL, {
    method: "POST",
    auth: true,
    json: { query: document, variables },
  });
  const data = await json(answer);
  const errors = Array.isArray(data?.errors) ? data.errors : [];
  if (!answer.ok || errors.length) {
    const message = errors
      .map((entry) => entry?.message)
      .filter((entry) => typeof entry === "string")
      .join("; ");
    return { ok: false, error: failure({ detail: message }, answer.status, "Uthana answered with an error.") };
  }
  return { ok: true, ...data?.data };
}

async function json(response) {
  return response.json().catch(() => undefined);
}

function failure(data, status, fallback) {
  const message = [
    typeof data?.detail === "string" ? data.detail : undefined,
    Array.isArray(data?.errors) ? data.errors.map((entry) => entry?.message).join("; ") : undefined,
    typeof data?.message === "string" ? data.message : undefined,
  ].find((entry) => typeof entry === "string" && entry.trim());
  const text = message ?? fallback;
  if (/401|unauthori[sz]ed|invalid api key/i.test(text) || status === 401)
    return "Uthana refused the API key. Check it in Settings → Providers.";
  if (/quota|characters_allowed|limit/i.test(text))
    return text;
  return text.slice(0, 1000);
}
