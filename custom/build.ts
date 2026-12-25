// Builds the server binary of this fork: bun custom/build.ts [target]     (default target: linux-x64)
//
// The web interface is unchanged here, so it is taken from the official release this branch is based on (checked
// against that release's SHA256SUMS) instead of compiling packages/desktop with Rust.
import { $ } from "bun"
import { mkdir, rm } from "node:fs/promises"
import path from "node:path"
import { brotliDecompressSync } from "node:zlib"
import { AppArchive } from "../packages/cli/src/app-archive"

const root = path.resolve(import.meta.dirname, "..")
const work = path.join(root, "custom/.build")
const target = process.argv[2] ?? "linux-x64"
const version = (await $`git -C ${root} describe --tags --abbrev=0 --match ${"v[0-9]*"}`.text()).trim().slice(1)
console.log(`building ${target}, based on official release ${version}`)

const base = `https://github.com/anomalyco/opencode/releases/download/v${version}`
const name = "opencode-linux-x64.tar.gz"
const web = path.join(work, "web")
await rm(work, { recursive: true, force: true })
await mkdir(web, { recursive: true })

const [archive, sums] = await Promise.all([download(name), download("SHA256SUMS")])
const expected = new TextDecoder()
  .decode(sums)
  .split("\n")
  .map((line) => line.trim().split(/\s+\*?/))
  .find((line) => line[1] === name)?.[0]
if (!expected || new Bun.CryptoHasher("sha256").update(archive).digest("hex") !== expected)
  throw new Error(`checksum of ${name} ${version} does not match`)
await Bun.write(path.join(work, name), archive)
await $`tar xzf ${path.join(work, name)} -C ${work}`

const files = webInterface(await Bun.file(path.join(work, "opencode")).bytes())
await Promise.all(
  Object.entries(files).map(([key, body]) => {
    const file = path.resolve(web, key)
    if (!file.startsWith(web + path.sep)) throw new Error(`unexpected path in the web interface: ${key}`)
    return Bun.write(file, brotliDecompressSync(body))
  }),
)
console.log(`web interface: ${Object.keys(files).length} files from the official ${version}`)

// Building for another platform needs that platform's native packages, which the build downloads itself.
const native = target === `${process.platform}-${process.arch}` ? ["--skip-install"] : []
await $`bun run build ${native}`.cwd(path.join(root, "packages/cli")).env({
  ...process.env,
  OPENCODE_CHANNEL: "latest",
  OPENCODE_VERSION: version,
  OPENCODE_TARGET: target,
  OPENCODE_WEB_DIR: web,
})
console.log(`done: packages/cli/dist/cli-${target}/bin/opencode`)

async function download(file: string) {
  const response = await fetch(`${base}/${file}`)
  if (!response.ok) throw new Error(`${file}: ${response.status}`)
  return response.bytes()
}

// The binary embeds the archive as is, so look for its JSON index and check the length written before it.
function webInterface(binary: Uint8Array) {
  const data = Buffer.from(binary.buffer, binary.byteOffset, binary.byteLength)
  for (let hit = data.indexOf('"index.html":['); hit !== -1; hit = data.indexOf('"index.html":[', hit + 1)) {
    for (let start = data.lastIndexOf('{"', hit); start >= 4 && hit - start < 1_000_000; ) {
      const length = data.readUInt32LE(start - 4)
      if (length > hit - start && length < 8_000_000 && data[start + length - 1] === 0x7d) {
        const files = AppArchive.decode(data.subarray(start - 4))
        if (files["index.html"] && files["app_bg.wasm"]) return files
      }
      start = data.lastIndexOf('{"', start - 1)
    }
  }
  throw new Error("web interface not found in the official binary")
}
