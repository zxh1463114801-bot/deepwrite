import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const nativeTree =
  process.env.DEEPWRITE_NATIVE_APPLICATION_TREE ??
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../exports/deepwrite-dw-mcp-20261203/application-tree"
  );

export async function nativeSymbols(relativePath) {
  const file = join(nativeTree, relativePath);
  const source = readFileSync(file, "utf8");
  const namespace = await import(pathToFileURL(file).href);
  const symbols = {};
  for (const match of source.matchAll(/^export \{ (.*?) \};/gmu)) {
    for (const entry of match[1].split(", ")) {
      const [name, exported = name] = entry.split(" as ");
      symbols[name] = namespace[exported];
    }
  }
  return symbols;
}

export const contracts = await nativeSymbols(
  "out/main/chunks/external-control-CwGofQ1g.js"
);
export const compiler = await nativeSymbols("out/main/chunks/src-CMVoedQd.js");
export const workspaceSymbols = await nativeSymbols(
  "out/main/chunks/sync-display-text-V4wveIxH.js"
);
export const z = Object.fromEntries(
  [
    "object",
    "string",
    "number",
    "boolean",
    "array",
    "record",
    "union",
    "unknown",
    "literal"
  ].map((key) => [key, contracts[key]])
);
z.enum = contracts._enum;
z.null = contracts._null;

export class ExternalControlError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export async function loadNativeCore() {
  const file = join(nativeTree, "out/main/utilities/core-entry.js");
  let source = readFileSync(file, "utf8");
  source = source.slice(
    0,
    source.indexOf("//#region src/utilities/core-entry.ts")
  );
  const bindings = {};
  for (const match of source.matchAll(/^import \{ (.*?) \} from "(.*?)";/gmu)) {
    const namespace = await import(
      match[2].startsWith(".")
        ? pathToFileURL(resolve(dirname(file), match[2])).href
        : match[2]
    );
    for (const specifier of match[1].split(", ")) {
      const [exported, local = exported] = specifier.split(" as ");
      bindings[local] = namespace[exported];
    }
  }
  source = source
    .replace(/^import .*?;\r?\n/gmu, "")
    .replaceAll("import.meta.url", JSON.stringify(pathToFileURL(file).href));
  return new Function(
    ...Object.keys(bindings),
    `${source}\nreturn { DwPresetStore, withDwPresetCommands, FolderCatalogStore, LongProjectStore, LongWorkspaceService, handleLongCoreCommand };`
  )(...Object.values(bindings));
}

export function nativeRegion(startMarker, endMarker, bindings, names) {
  const source = readFileSync(join(nativeTree, "out/main/index.js"), "utf8");
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0)
    throw new Error(`Missing native region ${startMarker}`);
  return new Function(
    ...Object.keys(bindings),
    `${source.slice(start, end)}\nreturn { ${names.join(", ")} };`
  )(...Object.values(bindings));
}
