import type { MediaTaskJournal } from "./media-task-journal.js";
import { Effect } from "effect";
import type {
  VideoAspectRatio,
  VideoGenerationReference,
  VideoModelRef,
  VideoResolution,
  VideoReferenceMode,
} from "../shared/contracts.js";

export interface VideoGenerationInput {
  prompt: string;
  referenceMode?: VideoReferenceMode;
  model?: VideoModelRef;
  references?: VideoReferenceAsset[];
  duration?: number;
  resolution?: VideoResolution;
  aspectRatio?: VideoAspectRatio;
}

export interface GeneratedVideo {
  bytes: Buffer;
  mediaType: "video/mp4";
  requestId?: string;
}

export interface VideoGenerationOptions {
  /**
   * Keeps a submitted task under the generation's recovery id, so a retry
   * resumes it. A generation that succeeds leaves the vendor's result in it:
   * the caller clears it once the video is stored.
   */
  journal?: MediaTaskJournal;
}

export interface VideoGenerator {
  generate(
    input: VideoGenerationInput,
    signal?: AbortSignal,
    options?: VideoGenerationOptions,
  ): Promise<GeneratedVideo>;
}

export interface VideoReferenceAsset {
  type: VideoGenerationReference["type"];
  name: string;
  mediaType: string;
  absolutePath: string;
  duration?: number;
}

export class VideoGenerationError extends Error {
  constructor(
    message: string,
    readonly statusCode = 502,
  ) {
    super(message);
  }
}

/**
 * Polls `step` until it returns a result, throws, is aborted, or the wait runs
 * out; `"pending"` from a step keeps the loop going after an interval's sleep.
 */
export function pollVideoResult<A>(
  options: {
    intervalMs: number;
    maxWaitMs: number;
    /** Shown when the whole wait runs out. */
    timeoutMessage: string;
    signal?: AbortSignal;
  },
  step: () => Effect.Effect<A | "pending">,
): Effect.Effect<A, VideoGenerationError> {
  return Effect.gen(function* () {
    while (true) {
      options.signal?.throwIfAborted();
      const result = yield* step();
      if (result !== "pending") return result;
      yield* Effect.sleep(options.intervalMs);
    }
  }).pipe(
    // The whole wait, the successful step's download included, gives up after maxWaitMs.
    Effect.timeout(options.maxWaitMs),
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(new VideoGenerationError(options.timeoutMessage, 504)),
    ),
  );
}
