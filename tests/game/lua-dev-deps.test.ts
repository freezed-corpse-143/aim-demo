import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");

async function waitForWasmoon(server: ViteDevServer): Promise<string[]> {
  let optimized: string[] = [];
  for (let attempt = 0; attempt < 100; attempt++) {
    const metadata = server.environments.client.depsOptimizer?.metadata;
    optimized = metadata ? Object.keys(metadata.optimized) : [];
    if (optimized.includes("wasmoon")) return optimized;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
  return optimized;
}

it("Vite dev 冷启动预打包 wasmoon，避免首次选择 Lua 脚本时运行期发现依赖", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "aim-lua-dev-deps-"));
  let server: ViteDevServer | undefined;
  try {
    server = await createServer({
      root: ROOT,
      configFile: join(ROOT, "vite.config.ts"),
      cacheDir,
      server: { middlewareMode: true, hmr: false },
      logLevel: "silent",
    });
    expect(await waitForWasmoon(server)).toContain("wasmoon");
  } finally {
    await server?.close();
    await rm(cacheDir, { recursive: true, force: true });
  }
}, 15_000);
