# yniverz/opencode

OpenCode with one addition: the server can publish its providers and models, so a client that logs in once with
`opencode auth login <server url>` uses them for sessions on its own machine. Clients stay the official OpenCode.

```jsonc
// server's opencode.json
{ "experimental": { "client_config": ["model", "providers", "agents", "policies"] } }
```

If clients reach the model servers another way than the server does, give them other addresses by provider ID. The server
keeps using each provider's own `baseURL`:

```jsonc
{ "experimental": { "client_base_urls": { "local": "https://models.example.com/v1" } } }
```

Published settings can be read without a password by anyone who can reach the server. Providers with credentials are
left out. Details are in `services/site/src/docs/content/enterprise.mdx`, "From an OpenCode server".

## Branches

- `serve-client-config`: the change alone, on upstream `dev`, for the pull request.
- `custom`: an official release plus the change, `client_base_urls` (only here) and this folder. Builds come from here.
- `dev`: upstream, unchanged.

## Build

Needs Git and the Bun version named in `package.json`:

```sh
bun install --frozen-lockfile
bun custom/build.ts            # packages/cli/dist/cli-linux-x64/bin/opencode
```

On GitHub, pushing a tag `custom-<version>-<n>` builds the same and attaches it to a release.

## Update to a new official release

```sh
git fetch upstream --tags
git rebase --onto v<new> v<old> custom
bun install --frozen-lockfile
(cd packages/server && bun test test/client-config.test.ts)
git push --force-with-lease origin custom
git tag custom-<new>-1 && git push origin custom-<new>-1
```

If only generated files conflict (`generated/`, `openapi.json`, `types.rs`), take upstream's: the server doesn't need them.
