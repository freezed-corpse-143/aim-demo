import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  // 版本只在 package.json 维护，界面与构建共用同一份。
  define: { __APP_VERSION__: JSON.stringify(version) },
  optimizeDeps: {
    // wasmoon 只在按需加载的 Lua Worker 内使用，不在入口静态扫描图中；
    // 显式预打包，避免首次选脚本时运行期发现新依赖并重写优化缓存。
    include: ["wasmoon"],
  },
  server: {
    strictPort: true,
    fs: {
      // 自定义 deny 会替换 Vite 的默认规则；同时拦住 /@fs 和带查询串的服务端文件。
      deny: [".env", ".env.*", "*.{crt,pem,key,p12,pfx,cer,der}", ".npmrc", ".yarnrc.yml", "**/.git/**", "**/server/**"],
    },
  },
  plugins: [{
    name: "browser-only",
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        const path = req.url?.split("?", 1)[0] ?? "";
        // 启动器已在 Vite 之前接管 API；单独运行 vite 不能把 index.html 当作曲库响应。
        if (path.startsWith("/api/music")) {
          res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end('{"code":"unavailable"}');
          return;
        }
        try {
          if (!/(^|[/\\])server([/\\]|$)/i.test(decodeURIComponent(path))) return next();
        } catch {
          res.writeHead(400).end();
          return;
        }
        res.writeHead(403).end();
      });
    },
  }],
});
