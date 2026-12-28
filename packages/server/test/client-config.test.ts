import { expect } from "bun:test"
import { WellKnown } from "@opencode/core/wellknown"
import { Document, Info } from "@opencode/schema/config"
import { Effect, Schema } from "effect"
import { FetchHttpClient, HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it, testEffect } from "../../core/test/lib/effect"
import { ClientConfig } from "../src/client-config"
import { ServerProcess } from "../src/process"

const live = testEffect(FetchHttpClient.layer)
const decode = Schema.decodeUnknownSync(Info)
const document = (input: unknown) => new Document({ type: "document", info: decode(input) })

const start = Effect.fnUntraced(function* (content: unknown) {
  const tmp = yield* tmpdirScoped("opencode-client-config-")
  const server = yield* ServerProcess.start<never, never>({
    hostname: "127.0.0.1",
    port: 0,
    password: "secret",
    database: { path: ":memory:" },
    models: { fetch: false },
    fs: { filewatcher: false },
    config: { directory: tmp.path, project: false, content: JSON.stringify(content) },
  })
  return HttpServer.formatAddress(server.address)
})

const status = (origin: string, path: string) =>
  Effect.promise(() => fetch(new URL(path, origin)).then((response) => response.status))

const local = {
  name: "Local",
  package: "@opencode/ai/providers/openai-compatible",
  settings: { baseURL: "http://10.0.0.5:11434/v1" },
  models: { coder: { name: "Coder", body: { reasoning_effort: "none" }, limit: { context: 65536, output: 8192 } } },
}

live.live("serves the chosen settings to clients without a password", () =>
  Effect.gen(function* () {
    const origin = yield* start({
      model: "local/coder",
      username: "server-only",
      providers: { local, hosted: { settings: { apiKey: "sk-private" } } },
      experimental: { client_config: ["model", "providers"] },
    })

    expect(yield* WellKnown.resolve({ origin })).toEqual([
      { model: { providerID: "local", model: "coder" }, providers: { local } },
    ])
    expect(yield* status(origin, "/api/config")).toBe(401)
    expect(yield* status(origin, "/.well-known/opencode/")).not.toBe(200)
    expect(yield* status(origin, "/.well-known/other")).toBe(401)
  }),
)

live.live("serves nothing unless the server opts in", () =>
  Effect.gen(function* () {
    const origin = yield* start({ model: "local/coder", providers: { local } })
    expect(yield* status(origin, ClientConfig.PATH)).toBe(404)
  }),
)

it.effect("leaves out providers with fields that may hold a credential", () =>
  Effect.sync(() => {
    const providers = {
      local,
      key: { settings: { apiKey: "private" } },
      custom: { settings: { subscriptionToken: "private" } },
      header: { headers: { "x-key": "private" } },
      model: { models: { a: { headers: { "x-key": "private" } } } },
      variant: { models: { a: { variants: [{ id: "b", settings: { secret: "private" } }] } } },
      user: { settings: { baseURL: "https://me:private@example.com/v1" } },
      query: { settings: { baseURL: "https://example.com/v1?key=private" } },
      identity: { identity: "private" },
    }
    const result = ClientConfig.make([
      document({
        model: "key/a",
        providers,
        agents: { build: { model: "local/coder", request: { headers: { "x-key": "private" } } } },
        experimental: { client_config: ["model", "providers", "agents"] },
      }),
    ])

    expect(result?.config).toEqual({
      providers: { local },
      agents: { build: { model: { providerID: "local", model: "coder" } } },
    })
    expect(result?.withheld.map((provider) => provider.id)).toEqual(
      Object.keys(providers).filter((id) => id !== "local"),
    )
    expect(JSON.stringify(result)).not.toContain('"private"')
  }),
)

it.effect("layers documents the way config does", () =>
  Effect.sync(() => {
    const result = ClientConfig.make([
      document({
        providers: { local },
        policies: [{ action: "provider.use", resource: "*", effect: "deny" }],
        experimental: { client_config: ["providers", "policies"] },
      }),
      document({
        providers: { local: { models: { coder: { name: "Renamed" } } } },
        policies: [{ action: "provider.use", resource: "local", effect: "allow" }],
      }),
    ])

    expect(result?.config).toEqual({
      providers: { local: { ...local, models: { coder: { ...local.models.coder, name: "Renamed" } } } },
      // Evaluated last match first, so the earlier document's policy still wins.
      policies: [
        { action: "provider.use", resource: "local", effect: "allow" },
        { action: "provider.use", resource: "*", effect: "deny" },
      ],
    })
  }),
)

it.effect("publishes other model server addresses for clients", () =>
  Effect.sync(() => {
    const result = ClientConfig.make([
      document({
        providers: {
          local,
          same: { ...local, name: "Same" },
          leak: { settings: { baseURL: "http://10.0.0.6:11434/v1" } },
        },
        experimental: {
          client_config: ["providers"],
          client_base_urls: {
            local: "https://models.example.com/local/v1",
            leak: "https://me:private@example.com/v1",
            missing: "https://example.com/v1",
          },
        },
      }),
    ])

    expect(result?.config).toEqual({
      providers: {
        local: { ...local, settings: { baseURL: "https://models.example.com/local/v1" } },
        same: { ...local, name: "Same" },
      },
    })
    expect(result?.withheld).toEqual([{ id: "leak", fields: ["settings.baseURL"] }])
  }),
)
