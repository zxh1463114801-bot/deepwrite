import { createTavernVariables } from "../apps/desktop/src/extras/dw-preset/tavern-variables.mjs";
import { createTavernImporter } from "../apps/desktop/src/extras/dw-preset/tavern-import.mjs";
import { createTavernMacros } from "../apps/desktop/src/extras/dw-preset/tavern-macros.mjs";
import { createTavernStateStore } from "../apps/desktop/src/extras/dw-preset/tavern-state.mjs";
import { createTavernRuntime } from "../apps/desktop/src/extras/dw-preset/tavern-runtime.mjs";

const marker = "// personal: tavern macros v2";

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) {
    throw new Error(`Tavern overlay anchor differs: ${before.slice(0, 100)}`);
  }
  return source.replace(before, after);
}

function bindFixed(
  variables,
  preset,
  selection,
  world,
  options,
  original,
  compile
) {
  const bound = variables.resolvePreset(preset, selection, world, options);
  if (!bound.ok) {
    return {
      ok: false,
      error: { code: "tavern_binding_invalid", message: bound.error.message }
    };
  }
  if (bound.preset === preset) return original;
  const fixed = compile(bound.preset, selection, options);
  if (fixed.ok) {
    fixed.value.notes.push(...bound.notes);
    if (bound.state) options.commitMacroState?.(bound.state);
  }
  return fixed;
}

export function applyTavernOverlay(files) {
  const variableSource = `const createTavernMacros = (${createTavernMacros.toString()});\nconst __dwTavernMacros = createTavernMacros();\nconst __dwTavernVariables = (${createTavernVariables.toString()})(__dwTavernMacros);\n`;
  const compilerSource = `${variableSource}const __dwTavernBindFixed = (${bindFixed.toString()});\n`;
  const importerSource = `${variableSource}const __dwTavernImporter = (${createTavernImporter.toString()})(__dwTavernVariables);\n`;
  const changes = new Map();
  const patch = (path, run) => {
    const source = files.get(path)?.replaceAll("\r\n", "\n");
    if (!source) throw new Error(`Tavern overlay input missing: ${path}`);
    if (source.includes(marker)) return;
    if (source.includes("// personal: tavern context bindings v1"))
      throw new Error(
        "Tavern overlay requires the original personal 1.9.5 baseline."
      );
    changes.set(path, run(source));
  };

  patch("out/main/chunks/src-CMVoedQd.js", (source) => {
    source = replaceOnce(
      source,
      "function compileDwPreset(preset, selection, worldPack, options = {}) {",
      `${marker}\n${compilerSource}function compileDwPreset(preset, selection, worldPack, options = {}) {`
    );
    return replaceOnce(
      source,
      '\tif (!checked.ok) return checked;\n\tconst text = TEXT$1[options.locale ?? "zh-CN"];',
      '\tif (!checked.ok) return checked;\n\tconst boundFixed = __dwTavernBindFixed(__dwTavernVariables, preset, selection, worldPack, options, fixed, compileDwPresetFixed);\n\tif (!boundFixed.ok) return boundFixed;\n\tfixed.value = boundFixed.value;\n\tconst text = TEXT$1[options.locale ?? "zh-CN"];'
    );
  });

  patch("out/renderer/assets/DwPresetWorkbenchPage-D-FcR54D.js", (source) => {
    source = replaceOnce(
      source,
      "function de(e,t,n,r={}){",
      `${marker}\n${compilerSource}function de(e,t,n,r={}){`
    );
    return replaceOnce(
      source,
      "let a=ae(e.modes.find(({id:e})=>e===t.modeId),n);if(!a.ok)return a;let o=",
      "let a=ae(e.modes.find(({id:e})=>e===t.modeId),n);if(!a.ok)return a;const boundFixed=__dwTavernBindFixed(__dwTavernVariables,e,t,n,r,i,ue);if(!boundFixed.ok)return boundFixed;i.value=boundFixed.value;let o="
    );
  });

  patch("out/main/utilities/core-entry.js", (source) => {
    source = replaceOnce(
      source,
      "function parseDwPresetText(text) {",
      `${marker}\n${importerSource}function parseDwPresetText(text) {`
    );
    return replaceOnce(
      source,
      '\tconst { format, schemaVersion } = value;\n\tif (format !== "deepwrite.dw-preset")',
      '\tif (value.format !== "deepwrite.dw-preset") {\n\t\ttry {\n\t\t\tconst converted = __dwTavernImporter.convert(value);\n\t\t\tif (converted) value = converted.preset;\n\t\t} catch (error) {\n\t\t\tthrow invalid(error.message);\n\t\t}\n\t}\n\tconst { format, schemaVersion } = value;\n\tif (format !== "deepwrite.dw-preset")'
    );
  });

  patch("out/main/index.js", (source) =>
    replaceOnce(
      source,
      "serviceName: `deepwrite-${this.name}`,\n\t\t\tenv: { ...process.env }",
      `${marker}\n\t\t\tserviceName: \`deepwrite-\${this.name}\`,\n\t\t\tenv: { ...process.env, ...(this.name === "agent" ? { DEEPWRITE_TAVERN_STATE_DIRECTORY: join(configurationPath, "config", "tavern-macros") } : {}) }`
    )
  );

  patch("out/main/chunks/src-LuL8I9Sf.js", (source) => {
    source = `${marker}\nimport { lstat as __dwMacroLstat, readFile as __dwMacroRead } from "node:fs/promises";\nimport { join as __dwMacroJoin, dirname as __dwMacroDirname } from "node:path";\nimport { s as __dwMacroWrite } from "./node-BugC12Bz.js";\nconst __dwTavernRuntime = (${createTavernRuntime.toString()})(${createTavernStateStore.toString()}, compileDwPreset, { directory: process.env.DEEPWRITE_TAVERN_STATE_DIRECTORY, join: __dwMacroJoin, dirname: __dwMacroDirname, lstat: __dwMacroLstat, readFile: __dwMacroRead, writeJsonAtomic: __dwMacroWrite });\n${source}`;
    source = replaceOnce(
      source,
      "\t\tconst compiled = compileDwPreset(member.preset, selection.value, {",
      "\t\tconst resolved = resolveSubagentModel(input, definition, `子智能体「${definition.name}」`);\n\t\tconst compiled = await __dwTavernRuntime.run(member.preset, selection.value, {"
    );
    source = replaceOnce(
      source,
      '\t\t\tdialogueMode: "messages"\n\t\t});\n\t\tif (!compiled.ok) return fail(compiled.error.message, identity);\n\t\tconst resolved = resolveSubagentModel(input, definition, `子智能体「${definition.name}」`);',
      '\t\t\tdialogueMode: "messages",\n\t\t\tsessionId: input.parentSessionId,\n\t\t\thistory: snapshotSubagentHistory(input.getParentMessages?.() ?? []),\n\t\t\tmodel: resolved.model\n\t\t});\n\t\tif (!compiled.ok) return fail(compiled.error.message, identity);'
    );
    source = replaceOnce(
      source,
      '\tconst compiled = compileDwPreset(preset, selection.value, request.world, {\n\t\tlocale: request.locale,\n\t\tdialogueMode: "messages"\n\t});',
      '\tconst compiled = await __dwTavernRuntime.run(preset, selection.value, request.world, {\n\t\tlocale: request.locale,\n\t\tdialogueMode: "messages",\n\t\ttest: true,\n\t\tsessionId: `dw-preset-test:${preset.id}`,\n\t\tmodel: runtimeConfig?.model ?? "deepwrite-faux"\n\t});'
    );
    return source;
  });

  for (const [path, source] of changes) files.set(path, source);
  return [...changes.keys()];
}
