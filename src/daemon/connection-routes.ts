import type { FastifyInstance, FastifyReply } from "fastify";
import { Cause, Effect, Exit } from "effect";
import type {
  CreateConnectionRequest,
  UpdateConnectionRequest,
} from "../shared/connections.js";
import type {
  McpServerDefinition,
  PluginConfigurationValues,
} from "../shared/plugins.js";
import { ConnectionError, type ConnectionService } from "./connections.js";
import { PluginConfigurationError } from "./plugin-configuration.js";

const configurationValues = {
  type: "object",
  additionalProperties: {
    anyOf: [{ type: "string" }, { type: "boolean" }, { type: "null" }],
  },
} as const;

/** `/connections`: the person's own MCP servers. Every change restarts the sessions that use them. */
export function registerConnectionRoutes(
  app: FastifyInstance,
  {
    connections,
    invalidate,
  }: {
    connections: ConnectionService;
    invalidate: () => void;
  },
) {
  const failed = (
    reply: FastifyReply,
    id: string | undefined,
    cause: unknown,
  ) => {
    if (
      cause instanceof ConnectionError ||
      cause instanceof PluginConfigurationError
    ) {
      const message = id
        ? connections.redact(id, cause.message)
        : cause.message;
      return reply.code(cause.statusCode).send({ error: message });
    }
    throw cause;
  };

  /** Async service methods surface their failure as a cause; sync ones throw. */
  const failedCause = (
    reply: FastifyReply,
    id: string | undefined,
    cause: Cause.Cause<never>,
  ) => failed(reply, id, Cause.squash(cause));

  app.get("/connections", () => connections.list());

  app.post<{ Body: CreateConnectionRequest }>(
    "/connections",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["displayName", "definition"],
          properties: {
            displayName: { type: "string", minLength: 1, maxLength: 100 },
            definition: { type: "object", additionalProperties: true },
            configuration: {
              type: "object",
              additionalProperties: { type: "object" },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const exit = await Effect.runPromiseExit(
        connections.create(request.body),
      );
      return Exit.match(exit, {
        onSuccess: (connection) => {
          invalidate();
          return reply.code(201).send(connection);
        },
        onFailure: (cause) => failedCause(reply, undefined, cause),
      });
    },
  );

  app.get<{ Params: { id: string } }>("/connections/:id", (request, reply) => {
    try {
      return connections.read(request.params.id);
    } catch (cause) {
      return failed(reply, undefined, cause);
    }
  });

  app.patch<{ Params: { id: string }; Body: UpdateConnectionRequest }>(
    "/connections/:id",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            displayName: { type: "string", minLength: 1, maxLength: 100 },
            enabled: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const exit = await Effect.runPromiseExit(
        connections.update(request.params.id, request.body),
      );
      return Exit.match(exit, {
        onSuccess: (connection) => {
          invalidate();
          return connection;
        },
        onFailure: (cause) => failedCause(reply, request.params.id, cause),
      });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/connections/:id",
    async (request, reply) => {
      const exit = await Effect.runPromiseExit(
        connections.remove(request.params.id),
      );
      return Exit.match(exit, {
        onSuccess: () => {
          invalidate();
          return reply.code(204).send();
        },
        onFailure: (cause) => failedCause(reply, undefined, cause),
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/connections/:id/definition",
    (request, reply) => {
      try {
        return {
          definition: connections.editableDefinition(request.params.id),
        };
      } catch (cause) {
        return failed(reply, request.params.id, cause);
      }
    },
  );

  app.put<{
    Params: { id: string };
    Body: { definition: McpServerDefinition };
  }>(
    "/connections/:id/definition",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["definition"],
          properties: {
            definition: { type: "object", additionalProperties: true },
          },
        },
      },
    },
    async (request, reply) => {
      const exit = await Effect.runPromiseExit(
        connections.setDefinition(request.params.id, request.body.definition),
      );
      return Exit.match(exit, {
        onSuccess: (connection) => {
          invalidate();
          return connection;
        },
        onFailure: (cause) => failedCause(reply, request.params.id, cause),
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/connections/:id/configuration",
    (request, reply) => {
      try {
        return connections.configurationView(request.params.id);
      } catch (cause) {
        return failed(reply, request.params.id, cause);
      }
    },
  );

  app.put<{
    Params: { id: string };
    Body: { values: PluginConfigurationValues };
  }>(
    "/connections/:id/configuration",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["values"],
          properties: { values: configurationValues },
        },
      },
    },
    async (request, reply) => {
      const exit = await Effect.runPromiseExit(
        connections.saveConfiguration(request.params.id, request.body.values),
      );
      return Exit.match(exit, {
        onSuccess: (view) => {
          invalidate();
          return view;
        },
        onFailure: (cause) => failedCause(reply, request.params.id, cause),
      });
    },
  );

  for (const action of ["test", "auth-start", "auth-complete"] as const) {
    app.post<{ Params: { id: string }; Body: { input?: string } }>(
      `/connections/:id/${action}`,
      {
        schema: {
          body: {
            type: "object",
            additionalProperties: false,
            properties: { input: { type: "string", maxLength: 16_000 } },
          },
        },
      },
      async (request, reply) => {
        const exit = await Effect.runPromiseExit(
          connections.test(request.params.id, action, request.body?.input),
        );
        return Exit.match(exit, {
          onSuccess: (result) => {
            if (action === "auth-complete") invalidate();
            return result;
          },
          onFailure: (cause) => {
            const error = Cause.squash(cause);
            if (error instanceof ConnectionError)
              return failed(reply, request.params.id, error);
            return reply
              .code(400)
              .send({
                error: connections.redact(
                  request.params.id,
                  error instanceof Error ? error.message : String(error),
                ),
              });
          },
        });
      },
    );
  }
}
