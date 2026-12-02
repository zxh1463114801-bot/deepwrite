export function createTavernImporter(variables) {
  const object = (v) =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  const fail = (message) => {
    throw new Error(`酒馆预设无法转换：${message}`);
  };
  const markers = new Map([
    ["charDescription", "characters"],
    ["charPersonality", "characters"],
    ["scenario", "state"],
    ["worldInfoBefore", "entries"],
    ["worldInfoAfter", "entries"],
    ["chatHistory", "previous"]
  ]);
  function split(text) {
    const parts = [];
    while (text.length > 20000) {
      let end = text.lastIndexOf("\n\n", 20000);
      if (end < 10000) end = text.lastIndexOf("\n", 20000);
      if (end < 10000) end = text.lastIndexOf(" ", 20000);
      if (end < 10000) end = 20000;
      const opening = text.lastIndexOf("{{", end - 1);
      if (opening >= 0 && text.indexOf("}}", opening) >= end) end = opening;
      if (end === 0) fail("变量占位符超过单字段长度限制。");
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      parts.push(text.slice(0, end));
      text = text.slice(end);
    }
    if (text) parts.push(text);
    return parts;
  }
  return {
    convert(value, { name, id } = {}) {
      if (!object(value) || value.format === "deepwrite.dw-preset") return null;
      let root = value,
        source = "chat-completion";
      if (value.version === 1 && ["full", "character"].includes(value.type)) {
        if (!object(value.data)) fail("Prompt Manager data 类型错误。");
        root = value.data;
        source = `prompt-manager:${value.type}`;
      }
      if (!("prompts" in root) && !("prompt_order" in root)) return null;
      if (!Array.isArray(root.prompts) || !Array.isArray(root.prompt_order))
        fail("缺少可信 prompts / prompt_order。");
      const report = {
        bindings: [],
        warnings: [
          "按写作上下文适配：描述与性格近似绑定 DW 人物整段，场景近似绑定 DW 世界状态；不是原生字段等价。"
        ],
        disabled: [],
        ignoredSettings: Object.keys(root).filter(
          (k) => !["prompts", "prompt_order"].includes(k)
        ),
        source
      };
      const prompts = new Map();
      for (const p of root.prompts) {
        if (
          !object(p) ||
          typeof p.identifier !== "string" ||
          !p.identifier ||
          prompts.has(p.identifier)
        )
          fail("提示标识缺失或重复。");
        if (
          p.role !== undefined &&
          !["system", "user", "assistant"].includes(p.role)
        )
          fail("角色类型错误。");
        if (p.content !== undefined && typeof p.content !== "string")
          fail("内容类型错误。");
        if (p.marker !== undefined && typeof p.marker !== "boolean")
          fail("marker 类型错误。");
        if (p.enabled !== undefined && typeof p.enabled !== "boolean")
          fail("enabled 必须为布尔值。");
        if (
          p.injection_position !== undefined &&
          ![0, 1].includes(p.injection_position)
        )
          fail("注入位置类型错误或不支持。");
        if (
          p.injection_trigger !== undefined &&
          (!Array.isArray(p.injection_trigger) ||
            p.injection_trigger.some((v) => typeof v !== "number"))
        )
          fail("触发器类型错误。");
        prompts.set(p.identifier, p);
      }
      const orders = source.startsWith("prompt-manager:")
        ? [{ order: root.prompt_order }]
        : root.prompt_order;
      if (orders.some((o) => !object(o) || !Array.isArray(o.order)))
        fail("顺序类型错误。");
      const preferred = orders.filter(
        (o) => o.character_id === 100001 || o.character_id === "100001"
      );
      const selected =
        preferred.length === 1
          ? preferred[0]
          : !preferred.length && orders.length === 1
            ? orders[0]
            : null;
      if (!selected) fail("顺序有多套或缺失，无法自动选择。");
      const seen = new Set(),
        fields = new Set(),
        texts = [];
      for (const row of selected.order) {
        if (
          !object(row) ||
          typeof row.identifier !== "string" ||
          typeof row.enabled !== "boolean"
        )
          fail("顺序条目或 enabled 类型错误。");
        if (seen.has(row.identifier)) fail("顺序包含重复标识。");
        seen.add(row.identifier);
        const p = prompts.get(row.identifier);
        if (!p) fail("顺序引用不存在的提示。");
        if (!row.enabled) {
          report.disabled.push(row.identifier);
          continue;
        }
        if (p.injection_position === 1 || p.injection_trigger?.length)
          fail("启用提示有不兼容的深度或条件注入。");
        if (p.marker) {
          if (
            ["personaDescription", "dialogueExamples"].includes(p.identifier)
          ) {
            report.warnings.push(
              `标记 ${p.identifier} 无 DW 上下文来源，已明确忽略。`
            );
            continue;
          }
          const field = markers.get(p.identifier);
          if (!field) fail("包含未知标记。");
          if (fields.has(field)) {
            report.warnings.push(`重复 ${field} 标记已合并。`);
            continue;
          }
          fields.add(field);
          texts.push(`{{dw.${field}}}`);
          report.bindings.push({
            macro: `marker:${p.identifier}`,
            target: field
          });
          continue;
        }
        const result = variables.convertText(p.content ?? "");
        if (result.unsupported.length)
          fail(
            `不支持的宏：${result.unsupported
              .slice(0, 12)
              .map((v) =>
                String(v)
                  .replace(/[^A-Za-z0-9_.:-]/g, "")
                  .slice(0, 60)
              )
              .join("、")}`
          );
        report.bindings.push(...result.bindings);
        let text = result.text;
        if (p.role && p.role !== "system") {
          text = `[原消息角色：${p.role}]\n${text}`;
          report.warnings.push(
            `${row.identifier} 的 ${p.role} 角色已转为文本标签，不保证等价。`
          );
        }
        if (text) texts.push(text);
      }
      for (const key of prompts.keys())
        if (!seen.has(key)) report.disabled.push(key);
      const combined = texts.join("\n\n");
      const parts = variables.splitText
        ? variables.splitText(combined)
        : split(combined);
      if (parts.length > 12) fail("超过 12 个部件，未截断文本。");
      const prompt =
        "由酒馆提示顺序转换；写作上下文采用近似适配，角色标签作为文本，部件按换行连接。";
      const fixed = parts.reduce(
        (sum, text, i) =>
          sum + text.length + `## 导入部件 ${i + 1}\n\n`.length + 2,
        prompt.length
      );
      if (fixed > 58000) fail("固定内容超过 58000 字符安全上限，未截断文本。");
      const title =
        name ??
        (typeof root.name === "string" && root.name.trim()
          ? root.name.trim()
          : "酒馆导入预设");
      const key = id ?? "tavern_import";
      if (typeof title !== "string" || !title.trim() || title.length > 80)
        fail("名称须为 1–80 字符。");
      if (
        typeof key !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(key)
      )
        fail("DW 标识无效。");
      const groups = parts.map((content, i) => ({
        id: `part_${i + 1}`,
        name: `导入部件 ${i + 1}`,
        variants: [{ id: "imported", name: "导入内容", content }]
      }));
      const losses = [];
      if (report.warnings.some((w) => w.includes("personaDescription")))
        losses.push("缺用户 Persona，标记已忽略");
      if (report.warnings.some((w) => w.includes("dialogueExamples")))
        losses.push("缺对白例子，标记已忽略");
      if (report.warnings.some((w) => w.includes("角色已转")))
        losses.push("非 system 角色转为文本标签");
      if (report.warnings.some((w) => w.includes("标记已合并")))
        losses.push("重复字段 marker 已合并");
      if (report.bindings.some(({ macro }) => macro.toLowerCase() === "char"))
        report.warnings.push("char 绑定掌世者名称，不是故事角色名。");
      if (report.bindings.some(({ macro }) => macro.toLowerCase() === "user"))
        report.warnings.push("user 绑定共创者显示标签，不是用户真实姓名。");
      report.runtimeMacros = [
        ...new Set(
          report.bindings
            .filter(({ target }) => target.startsWith("macro:"))
            .map(({ macro }) => macro)
        )
      ];
      if (report.runtimeMacros.length)
        report.warnings.push(
          "运行宏按新引擎顺序求值；历史与模型取自正式调用，预览/试运行状态独立；缺失的扩展上下文会提示。"
        );
      const description = `酒馆转换；char→掌世者名、user→共创者；描述/性格→人物整段、场景→世界状态为近似写作适配；${losses.join("；") || "角色标签和 marker 按固定部件换行连接"}；${report.runtimeMacros.length ? "含运行宏，采用新引擎顺序求值；" : ""}${report.disabled.length} 项停用；未复制采样与连接配置。`;
      return {
        preset: {
          format: "deepwrite.dw-preset",
          schemaVersion: 1,
          id: key,
          name: title.trim(),
          description,
          version: 1,
          persona: { name: "掌世者", prompt, dialogue: [] },
          groups,
          modes: [
            {
              id: "imported",
              name: "导入搭配",
              instruction: "",
              requiredInputs: [],
              selection: Object.fromEntries(
                groups.map((g) => [g.id, "imported"])
              )
            }
          ],
          samples: []
        },
        report
      };
    }
  };
}
