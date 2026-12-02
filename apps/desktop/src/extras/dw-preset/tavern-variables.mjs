import { createTavernMacros } from "./tavern-macros.mjs";

export function createTavernVariables(macros = createTavernMacros()) {
  const aliases = new Map([
    ["char", "persona.name"],
    ["user", "user"],
    ["description", "characters"],
    ["personality", "characters"],
    ["scenario", "state"],
    ["input", "task"]
  ]);
  const fields = new Map([
    ["rules", "规则"],
    ["characters", "人物"],
    ["entries", "条目"],
    ["state", "世界状态"],
    ["previous", "前文"],
    ["task", "需求"],
    ["persona.name", "掌世者名称"],
    ["user", "共创者标签"]
  ]);
  const maximum = 60000;
  const stateful =
    /^(?:(?:set|add|inc|dec|get|has|delete|flush)(?:global)?var(?:key|index)?|(?:global)?varexists)$/u;

  function convertText(text) {
    if (typeof text !== "string") throw new TypeError("提示词必须是文本。");
    const bindings = new Map();
    const converted = text
      .replace(
        /\{\{\s*time_UTC([+-]\d{1,2}(?::\d{2})?)\s*\}\}/giu,
        "{{time::UTC$1}}"
      )
      .replace(
        /<(USER|BOT|CHAR|GROUP|CHARIFNOTGROUP)>/giu,
        (_, name) =>
          `{{${name.toLowerCase() === "bot" ? "char" : name.toLowerCase()}}}`
      )
      .replace(/\{\{\s*([a-z.]+)\s*\}\}/giu, (token, name) => {
        const key = name.toLowerCase();
        const target = key.startsWith("dw.") ? key.slice(3) : aliases.get(key);
        if (!target || !fields.has(target)) return token;
        bindings.set(name, { macro: name, target });
        return `{{dw.${target}}}`;
      });
    const inspected = macros.inspect(converted);
    for (const name of inspected.names) {
      if (!name.startsWith("dw.") && !bindings.has(name))
        bindings.set(name, { macro: name, target: `macro:${name}` });
    }
    return {
      text: converted,
      bindings: [...bindings.values()],
      unsupported: inspected.unsupported
    };
  }

  function resolvePreset(preset, selection, world, options = {}) {
    const selected = selection.groups.map((picked) => {
      const group = preset.groups.find((item) => item.id === picked.groupId);
      return {
        group,
        variant: group?.variants.find((item) => item.id === picked.variantId)
      };
    });
    const mode = preset.modes.find((item) => item.id === selection.modeId);
    const texts = [
      preset.persona.prompt,
      ...preset.persona.dialogue.map((turn) => turn.text),
      ...selected.flatMap(({ variant }) => (variant ? [variant.content] : [])),
      mode?.instruction ?? ""
    ];
    if (
      !texts.some(
        (text) =>
          text.includes("{{") ||
          text.includes("\\{") ||
          /<(?:USER|BOT|CHAR|GROUP|CHARIFNOTGROUP)>/iu.test(text)
      )
    )
      return { ok: true, preset, bindings: [], notes: [] };
    const notes = new Set(),
      bindings = new Set();
    const english = options.locale === "en-US";
    const label = english ? "Co-creator" : "共创者";
    const missing = (name) => {
      notes.add(
        english
          ? `No DW context was supplied for ${name}; its macro expanded to empty text.`
          : `本次未提供 DW「${fields.get(name) ?? name}」，对应宏以空内容展开。`
      );
      return "";
    };
    const history = (Array.isArray(options.history) ? options.history : [])
      .filter((message) => ["user", "assistant"].includes(message?.role))
      .map((message, index) => ({
        role: message.role,
        id: message.id ?? index,
        text:
          typeof message.content === "string"
            ? message.content
            : (Array.isArray(message.content) ? message.content : [])
                .filter(
                  (part) =>
                    part?.type === "text" && typeof part.text === "string"
                )
                .map((part) => part.text)
                .join("\n")
      }))
      .filter((message) => message.text.length > 0);
    const context = new Map([
      ["persona", options.persona],
      [
        "mesexamples",
        options.mesExamples ??
          preset.persona.dialogue
            .map(
              (turn) =>
                `${turn.speaker === "user" ? label : preset.persona.name}: ${turn.text}`
            )
            .join("\n")
      ],
      [
        "mesexamplesraw",
        options.mesExamples ??
          preset.persona.dialogue.map((turn) => turn.text).join("\n")
      ],
      ["summary", options.summary],
      ["lastmessage", history.at(-1)?.text],
      [
        "lastusermessage",
        history.findLast((message) => message.role === "user")?.text
      ],
      [
        "lastcharmessage",
        history.findLast((message) => message.role === "assistant")?.text
      ],
      ["lastmessageid", history.at(-1)?.id],
      ["firstincludedmessageid", history[0]?.id],
      [
        "model",
        typeof options.model === "string" ? options.model : options.model?.id
      ],
      ["maxcontext", options.maxContextTokens ?? options.model?.contextWindow],
      [
        "maxcontexttokens",
        options.maxContextTokens ?? options.model?.contextWindow
      ],
      ["systemprompt", options.systemPrompt],
      ["authorsnote", options.authorsNote],
      ["original", options.original],
      ["chatid", options.sessionId],
      ["charversion", preset.version],
      ["group", options.group],
      ["groupnotmuted", options.group],
      ["charifnotgroup", options.group ? "" : preset.persona.name],
      ["charprompt", options.charPrompt],
      ["charjailbreak", options.charJailbreak],
      ["swipeid", options.swipeId],
      ["lastswipeid", options.swipeId],
      ["swipes", options.swipes]
    ]);
    const local = new Map(options.macroState?.local ?? []);
    const global = new Map(options.macroState?.global ?? []);
    const environment = {
      local,
      global,
      notes,
      locale: options.locale,
      now: options.now ?? new Date(),
      random: options.random,
      seed: options.seed ?? options.sessionId ?? JSON.stringify(world),
      resolve(name) {
        const key = name.toLowerCase();
        const target = key.startsWith("dw.")
          ? key.slice(3)
          : key === "charname"
            ? "persona.name"
            : key === "username"
              ? "user"
              : aliases.get(key);
        bindings.add(target ?? key);
        if (target === "persona.name") return preset.persona.name;
        if (target === "user") return label;
        if (fields.has(target)) {
          const value = world[target];
          if (value === undefined || value === "") return missing(target);
          if (typeof value !== "string")
            throw new TypeError(`DW ${fields.get(target)}必须是文本。`);
          return value.trim() ? value : missing(target);
        }
        if (key === "hasextension") {
          notes.add(
            english
              ? "SillyTavern extensions are unavailable in DW."
              : "DW 未加载酒馆扩展，hasExtension 返回 false。"
          );
          return "false";
        }
        if (key === "outlet") {
          notes.add(
            english
              ? "SillyTavern World Info outlets are unavailable in DW."
              : "DW 没有酒馆世界书 outlet 数据来源，outlet 宏展开为空。"
          );
          return "";
        }
        if (context.has(key)) {
          const value = context.get(key);
          return value === undefined || value === null || value === ""
            ? missing(key)
            : String(value);
        }
        return undefined;
      }
    };
    let total = 0,
      usesState = false;
    const resolve = (text, trim = true) => {
      const converted = convertText(text);
      if (converted.unsupported.length)
        throw new Error(
          `不支持的酒馆宏或语法：${converted.unsupported.slice(0, 12).join("、")}。`
        );
      for (const binding of converted.bindings) {
        bindings.add(binding.target);
        if (stateful.test(binding.macro)) usesState = true;
        if (
          [
            "random",
            "roll",
            "date",
            "time",
            "weekday",
            "isodate",
            "isotime",
            "datetimeformat"
          ].includes(binding.macro)
        )
          notes.add(
            english
              ? "Random and time macros are evaluated for each compilation; the preview may differ from the actual run."
              : "随机和时间宏在每次编译时求值，预览值可能与实际运行不同。"
          );
      }
      const rendered = macros.evaluate(converted.text, environment);
      total += trim ? rendered.trim().length : rendered.length;
      if (total > maximum)
        throw new Error("变量展开后的固定内容超过 60,000 字符上限。");
      return rendered;
    };
    try {
      const prompt = resolve(preset.persona.prompt);
      const dialogue = preset.persona.dialogue.map((turn) => ({
        ...turn,
        text: resolve(turn.text, false)
      }));
      const variants = new Map();
      for (const { group, variant } of selected)
        if (variant)
          variants.set(group.id, {
            ...variant,
            content: resolve(variant.content)
          });
      const instruction = mode ? resolve(mode.instruction) : "";
      if (usesState && !options.macroState)
        notes.add(
          english
            ? "Macro state is isolated for this preview; actual conversation state may differ."
            : "本次预览的变量状态独立；正式会话运行会读取该会话与全局变量。"
        );
      const state = { local: [...local], global: [...global] };
      if (JSON.stringify(state).length > maximum)
        throw new Error("酒馆变量状态超过 60,000 字符上限。");
      return {
        ok: true,
        preset: {
          ...preset,
          persona: { ...preset.persona, prompt, dialogue },
          groups: preset.groups.map((group) => ({
            ...group,
            variants: group.variants.map((variant) =>
              variants.get(group.id)?.id === variant.id
                ? variants.get(group.id)
                : variant
            )
          })),
          modes: preset.modes.map((item) =>
            item.id === mode?.id ? { ...item, instruction } : item
          )
        },
        bindings: [...bindings],
        notes: [...notes],
        state
      };
    } catch (error) {
      const message = [
        "Tavern macro: output-limit",
        "Tavern macro: input-limit"
      ].includes(error.message)
        ? "变量展开后的固定内容超过 60,000 字符上限。"
        : error.message;
      return { ok: false, error: { message } };
    }
  }
  return {
    convertText,
    resolvePreset,
    splitText: (text) => macros.split(text, 20000)
  };
}
