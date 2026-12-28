// Zero-dependency TypeScript build: uses Node's built-in type stripping (Node >= 22.13).
// It mirrors src/**/*.ts into dist/**/*.js for each Lambda package.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packages = ["ticket-api", "ticket-issuer"];

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

if (typeof stripTypeScriptTypes !== "function") {
  console.error("BUILD_FAIL Node >= 22.13 is required (module.stripTypeScriptTypes is missing)");
  process.exit(1);
}

for (const name of packages) {
  const srcDir = path.join(root, name, "src");
  const distDir = path.join(root, name, "dist");
  if (!fs.existsSync(srcDir)) continue;
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  for (const file of walk(srcDir)) {
    const rel = path.relative(srcDir, file).replace(/\.ts$/, ".js");
    const target = path.join(distDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const source = fs.readFileSync(file, "utf8");
    const stripped = stripTypeScriptTypes(source, { mode: "strip" });
    fs.writeFileSync(target, stripped, "utf8");
  }
  console.log("BUILT " + name + " -> " + path.relative(root, distDir));
}
console.log("BUILD_OK ticket-api ticket-issuer");
