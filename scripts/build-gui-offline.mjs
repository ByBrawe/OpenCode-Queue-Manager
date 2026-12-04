// Source-only, dependency-free recovery path for this plain-JS GUI.
// Not a replacement for the official OpenCode SDK Vite build or a release check.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modules = [
  [
    "src/queue-core.mjs",
    "__oqmCore",
    {}
  ],
  [
    "src/draft-order.mjs",
    "__oqmOrder",
    {}
  ],
  [
    "src/i18n/labels.mjs",
    "__oqmLabels",
    {}
  ],
  [
    "src/i18n/details.mjs",
    "__oqmDetails",
    {}
  ],
  [
    "src/i18n/index.mjs",
    "__oqmI18n",
    {
      "./labels.mjs": "__oqmLabels",
      "./details.mjs": "__oqmDetails"
    }
  ],
  [
    "src/gui-experimental.mjs",
    "__oqmGUI",
    {
      "./queue-core.mjs": "__oqmCore",
      "./draft-order.mjs": "__oqmOrder",
      "./i18n/index.mjs": "__oqmI18n"
    }
  ]
];
function bundleGui(sources, modules) {
  const allowed=new Set(["@opencode/plugin/gui","effect","solid-js"]);
  const pieces=["// Generated from src by scripts/build-gui-offline.mjs; NOT an official Vite build.\n// Keep the official @opencode/plugin/gui/vite build as the release path.\n\"use strict\";\n"];
  for(const [path,name,locals] of modules) {
    let body=sources[path].replace(/\r\n/g,"\n");
    const exported=[];
    body=body.replace(/^import\s+\{([^}\n]+)\}\s+from\s+["']([^"']+)["'];[ \t]*$/gm,(_,names,from)=>{
      if(!/^[\w\s,]+$/.test(names))throw Error(`Unsupported named import in ${path}: ${names}`);
      if(Object.prototype.hasOwnProperty.call(locals,from))return `const {${names}} = ${locals[from]};`;
      if(allowed.has(from))return `const {${names}} = require(${JSON.stringify(from)});`;
      throw Error(`Unsupported import ${from} in ${path}`);
    });
    body=body.replace(/^export (const|function|async function) ([A-Za-z_$][\w$]*)/gm,(_,kind,id)=>{exported.push(id);return `${kind} ${id}`});
    const isEntry=name==="__oqmGUI";
    if(isEntry) {
      if(!body.includes("export default definition;"))throw Error("Missing GUI default export");
      body=body.replace(/^export default definition;[ \t]*$/m,"");
      if(exported.length)throw Error("Unexpected named GUI exports");
    } else if(!exported.length)throw Error(`Missing exports: ${path}`);
    if(/^\s*(?:import|export)\s/m.test(body)||/\bimport\s*\(/.test(body))throw Error(`Unsupported module syntax: ${path}`);
    pieces.push(`\n// ${path}\nconst ${name} = (() => {\n${body.trimEnd()}\nreturn ${isEntry?"definition":"{ "+exported.join(", ")+" }"};\n})();\n`);
  }
  pieces.push("\nmodule.exports = { default: __oqmGUI };\n");
  return pieces.join("");
}
const sources = Object.fromEntries(await Promise.all(modules.map(async ([path]) => [path, await readFile(resolve(root, path), "utf8")])));
const output = bundleGui(sources, modules);
await mkdir(resolve(root, "dist"), { recursive: true });
await writeFile(resolve(root, "dist/gui-experimental.cjs"), output, "utf8");
console.log("Generated source-only GUI bundle; official SDK Vite build remains required for release.");
