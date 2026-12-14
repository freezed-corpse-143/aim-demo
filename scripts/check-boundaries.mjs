/**
 * 模块边界门禁。仓库的 TypeScript 为 7.x，typescript-eslint 尚不支持，
 * 因此这里只做两件确定性的检查：跨层 import 与 model 里的平台 API。
 * 换用 ESLint 的当口是 typescript-eslint 支持 TS 7 之后，规则可以照抄下面的表。
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** 每层允许的相对目录；`ui` 只出 VNode，`model` 不碰平台。 */
const RULES = {
  model: { forbid: ["store", "app", "ui", "audio", "render", "game", "main.ts"] },
  ui: { forbid: ["store", "app", "main.ts"] },
  store: { forbid: ["ui", "app", "main.ts"] },
};

const PLATFORM = /\b(?:window\.|document\.|localStorage\.|sessionStorage\.|indexedDB\.|new\s+Worker|new\s+AudioContext|requestAnimationFrame\()|globalThis\.fetch\s*\(|(?<!\.)\bfetch\s*\(/;
/** import/export 的模块说明符；[^;]* 跨行，覆盖多行 import 与 export ... from。 */
const IMPORT = /(?:^|[\n;])\s*(?:import|export)\s+(?:[^;]*?\sfrom\s+)?["']([^"']+)["']/g;
const REQUIRE = /require\(\s*["']([^"']+)["']\s*\)/g;
/** 错误提示走页面提示区，不用阻塞弹窗；控制台只允许 logger 落地。 */
const ALERT = /\balert\(/;
const CONSOLE = /\bconsole\.(?:log|warn|error|info|debug)\(/;
const CONSOLE_OWNER = "app/logger.ts";

/** 只在报错时数换行，避免每个 import 都切一次全文前缀。 */
function lineAt(src, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (src.charCodeAt(i) === 10) line++;
  return line;
}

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
  const src = await readFile(path, "utf8");
  const lines = src.split("\n");

  if (rule) {
    for (const m of src.matchAll(IMPORT)) {
      const spec = m[1];
      if (!spec.startsWith(".")) continue;
      const target = join(dirname(rel), spec).split("\\").join("/");
      const hit = rule.forbid.find((name) => target === name || target.startsWith(`${name}/`));
      if (!hit) continue;
      const keyword = m.index + m[0].search(/\b(?:import|export)\b/);
      problems.push(`${rel}:${lineAt(src, keyword)} 跨层 import：${layer} → ${hit}（${spec}）`);
    }
    for (const m of src.matchAll(REQUIRE)) {
      const spec = m[1];
      if (!spec.startsWith(".")) continue;
      const target = join(dirname(rel), spec).split("\\").join("/");
      const hit = rule.forbid.find((name) => target === name || target.startsWith(`${name}/`));
      if (hit) problems.push(`${rel}:${lineAt(src, m.index)} 跨层 import：${layer} → ${hit}（${spec}）`);
    }
  }

  lines.forEach((line, index) => {
    const at = `${layer}/${rel.slice(layer.length + 1)}:${index + 1}`;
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
