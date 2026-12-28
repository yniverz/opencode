export * as ClientConfig from "./client-config"

import { ConfigIntegration } from "@opencode/core/config/integration"
import { type Document, type Entry, Info } from "@opencode/schema/config"
import type { ConfigExperimental } from "@opencode/schema/config/experimental"
import type { ConfigProvider } from "@opencode/schema/config/provider"
import { isRecord } from "@opencode/util/record"
import { Effect, Ref, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { BaseConfig } from "./base-config"

export const PATH = "/.well-known/opencode"

const encode = Schema.encodeSync(Info)
const decode = Schema.decodeUnknownSync(Info)

// Provider packages define their own settings, any of which can hold a credential, and config has already replaced
// `{env:NAME}` and `{file:path}` with their values. So only settings known to be safe are published.
const publicSettings = new Set([
  "baseURL",
  "timeout",
  "headerTimeout",
  "chunkTimeout",
  "compaction",
  "cache",
  "transport",
  "encoding",
])

/**
 * Serves the settings named in `experimental.client_config` as a well-known manifest, so clients that log in to this
 * server run sessions on their own machine with its providers and models. Clients fetch the manifest before they have a
 * credential, so it needs no password.
 */
export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const entries = yield* BaseConfig.make
    const warned = yield* Ref.make("")
    yield* router.add(
      "GET",
      PATH,
      Effect.gen(function* () {
        const result = make(yield* entries)
        if (!result) return HttpServerResponse.empty({ status: 404 })
        const withheld = JSON.stringify(result.withheld)
        // Clients poll the manifest, so warn only when the answer changes.
        if (result.withheld.length && (yield* Ref.getAndSet(warned, withheld)) !== withheld)
          yield* Effect.logWarning("providers left out of client config", { providers: result.withheld })
        return HttpServerResponse.jsonUnsafe(
          {
            // A login needs a command that prints a credential. Nothing here uses it, so run one every OS has.
            auth: { command: ["whoami"], env: "OPENCODE_CLIENT" },
            config: result.config,
          },
          { headers: { "cache-control": "no-store" } },
        )
      }),
    )
  }),
)

/** Builds the published config, and lists the providers left out with the fields that may hold a credential. */
export function make(entries: readonly Entry[]) {
  // Config an organization delivers to this server is not this server's to pass on.
  const documents = entries.filter(
    (entry): entry is Document =>
      entry.type === "document" &&
      !(entry instanceof ConfigIntegration.Document) &&
      !(entry instanceof ConfigIntegration.WellKnownDocument),
  )
  const keys = documents.findLast((document) => document.info.experimental?.client_config !== undefined)?.info
    .experimental?.client_config
  if (!keys?.length) return
  const own = documents.map((document) => encode(document.info)).reduce<unknown>(merge, {})
  const { providers, experimental } = decode(own)
  const addresses = Object.entries(experimental?.client_base_urls ?? {})
    .filter(([id]) => providers?.[id])
    .map(([id, baseURL]) => [id, { settings: { baseURL } }])
  const merged = decode(merge(own, addresses.length ? { providers: Object.fromEntries(addresses) } : {}))
  const withheld = Object.entries(merged.providers ?? {}).flatMap(([id, provider]) => {
    const fields = privateFields(provider)
    return fields.length ? [{ id, fields }] : []
  })
  const hidden = new Set(withheld.map((provider) => provider.id))
  const values: Record<Key, Partial<Info>> = {
    model: { model: merged.model && !hidden.has(merged.model.providerID) ? merged.model : undefined },
    default_agent: { default_agent: merged.default_agent },
    providers: {
      providers: Object.fromEntries(Object.entries(merged.providers ?? {}).filter(([id]) => !hidden.has(id))),
    },
    agents: {
      // `request` holds headers.
      agents: Object.fromEntries(
        Object.entries(merged.agents ?? {}).map(([id, agent]) => [id, { ...agent, request: undefined }]),
      ),
    },
    // The last matching policy wins within a document, and the earliest document wins across them.
    policies: { policies: documents.toReversed().flatMap((document) => document.info.policies ?? []) },
  }
  return {
    config: encode(new Info(Object.assign({}, ...keys.map((key) => values[key])))),
    withheld: keys.includes("providers") ? withheld : [],
  }
}

type Key = NonNullable<ConfigExperimental.Info["client_config"]>[number]

function privateFields(provider: ConfigProvider.Info) {
  const models = Object.values(provider.models ?? {})
  const fields = [provider, ...models, ...models.flatMap((model) => model.variants ?? [])].flatMap((overlay) => [
    ...(Object.keys(overlay.headers ?? {}).length ? ["headers"] : []),
    ...Object.keys(overlay.settings ?? {})
      .filter((key) => !publicSettings.has(key))
      .map((key) => `settings.${key}`),
    ...(hasCredentials(overlay.settings?.baseURL) ? ["settings.baseURL"] : []),
  ])
  return Array.from(new Set(provider.identity ? [...fields, "identity"] : fields))
}

// A URL can carry a credential as user info or in its query.
function hasCredentials(input: unknown) {
  if (typeof input !== "string") return false
  const url = URL.parse(input)
  return url === null || url.username !== "" || url.password !== "" || url.search !== ""
}

function merge(base: unknown, next: unknown): unknown {
  if (!isRecord(base) || !isRecord(next)) return next
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(next).map(([key, value]) => [key, key in base ? merge(base[key], value) : value]),
    ),
  }
}
