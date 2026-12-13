/**
 * 模块边界门禁。仓库的 TypeScript 为 7.x，typescript-eslint 尚不支持，
 * 因此这里只做两件确定性的检查：跨层 import 与 model 里的平台 API。
 * 换用 ESLint 的当口是 typescript-eslint 支持 TS 7 之后，规则可以照抄下面的表。
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

/** 每层允许的相对目录；`ui` 只出 VNode，`model` 不碰平台。 */
const RULES = {
  model: { forbid: ["store", "app", "ui", "audio", "render", "game", "main.ts"] },
  ui: { forbid: ["store", "app", "main.ts"] },
  store: { forbid: ["ui", "app", "main.ts"] },
};

const PLATFORM = /\b(?:window\.|document\.|localStorage\.|sessionStorage\.|indexedDB\.|new\s+Worker|new\s+AudioContext|requestAnimationFrame\()/;
/** 错误提示走页面提示区，不用阻塞弹窗；控制台只允许 logger 落地。 */
const ALERT = /\balert\(/;
const CONSOLE = /\bconsole\.(?:log|warn|error|info|debug)\(/;
const CONSOLE_OWNER = "app/logger.ts";

async function files(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await files(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
}

const problems = [];
const layers = new Set(Object.keys(RULES));
for (const path of await files(join(root, "src"))) {
  const rel = relative(join(root, "src"), path).split("\\").join("/");
  const layer = rel.split("/")[0];
  const rule = layers.has(layer) ? RULES[layer] : null;
  const lines = (await readFile(path, "utf8")).split("\n");

  lines.forEach((line, index) => {
    const at = `${layer}/${rel.slice(layer.length + 1)}:${index + 1}`;
    const specifier = line.match(/^\s*(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]/)?.[1]
      ?? line.match(/require\(['"]([^'"]+)['"]\)/)?.[1];
    if (rule && specifier) {
      const target = specifier.replace(/^\.\.\//, "").replace(/^\.\//, "");
      if (!specifier.startsWith(".")) return;
      const hit = rule.forbid.find((name) => target === name || target.startsWith(`${name}/`));
      if (hit) problems.push(`${at} 跨层 import：${layer} → ${hit}（${specifier}）`);
    }
    if (layer === "model" && PLATFORM.test(line) && !/^\s*(\*|\/\/)/.test(line)) {
      problems.push(`${at} model 使用平台 API：${line.trim().slice(0, 80)}`);
    }
    if (/^\s*(\*|\/\/)/.test(line)) return;
    if (ALERT.test(line)) problems.push(`${at} 使用阻塞弹窗 alert：改走页面提示区`);
    if (CONSOLE.test(line) && rel !== CONSOLE_OWNER) {
      problems.push(`${at} 直接调用 console：注入 Logger（src/app/logger.ts）`);
    }
  });
}

if (problems.length) {
  console.error(`边界检查失败，${problems.length} 处：\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("边界检查通过：model / ui / store 未越层；无 alert / 裸 console。");
