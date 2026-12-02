import { describe, expect, it } from "vitest";
import { createTavernVariables } from "../apps/desktop/src/extras/dw-preset/tavern-variables.mjs";

const variables = createTavernVariables();
const preset = () => ({
  persona: {
    name: "叙事者",
    prompt: "{{dw.persona.name}} / {{dw.user}} / {{dw.characters}}",
    dialogue: [{ speaker: "persona", text: "{{dw.rules}}" }]
  },
  groups: [
    {
      id: "g",
      variants: [
        { id: "v", content: "{{dw.entries}}\n{{dw.previous}}" },
        { id: "unused", content: "{{dw.unknown}}" }
      ]
    }
  ],
  modes: [
    { id: "write", instruction: "{{dw.state}}\n{{dw.task}}" },
    { id: "unused", instruction: "{{dw.unknown}}" }
  ]
});
const selection = {
  modeId: "write",
  groups: [{ groupId: "g", variantId: "v" }]
};
const world = {
  rules: "规则A",
  characters: "人物A",
  entries: "条目A",
  previous: "前文A",
  state: "状态A",
  task: "任务A"
};

describe("酒馆宏与 DW 上下文绑定", () => {
  it("没有 DW 绑定的原生文本保持原有编译规则", () => {
    const source = preset();
    source.persona.prompt = "";
    source.persona.dialogue = [];
    source.groups[0].variants[0].content = " ".repeat(20000);
    source.modes[0].instruction = "";
    source.groups = Array.from({ length: 4 }, (_, i) => ({
      id: `g${i}`,
      variants: [{ id: "v", content: " ".repeat(20000) }]
    }));
    const pick = {
      modeId: "write",
      groups: source.groups.map((group) => ({
        groupId: group.id,
        variantId: "v"
      }))
    };
    const result = variables.resolvePreset(source, pick, world);
    expect(result.ok).toBe(true);
    expect(result.preset).toBe(source);
  });
  it.each([
    ["char", "persona.name"],
    ["user", "user"],
    ["description", "characters"],
    ["personality", "characters"],
    ["scenario", "state"],
    ["input", "task"]
  ])("转换 %s 为 %s", (macro, target) => {
    expect(variables.convertText(`x{{ ${macro.toUpperCase()} }}y`)).toEqual({
      text: `x{{dw.${target}}}y`,
      bindings: [{ macro: macro.toUpperCase(), target }],
      unsupported: []
    });
  });

  it("接入六项真实世界包字段，并保留原预设", () => {
    const source = preset();
    const before = structuredClone(source);
    const result = variables.resolvePreset(source, selection, world);
    expect(result.ok).toBe(true);
    expect(result.preset.persona.prompt).toBe("叙事者 / 共创者 / 人物A");
    expect(result.preset.persona.dialogue[0].text).toBe("规则A");
    expect(result.preset.groups[0].variants[0].content).toBe("条目A\n前文A");
    expect(result.preset.modes[0].instruction).toBe("状态A\n任务A");
    expect(result.notes).toEqual([]);
    expect(source).toEqual(before);
  });

  it("同一预设逐次读取新任务，不缓存上次的作品内容", () => {
    const source = preset();
    const first = variables.resolvePreset(source, selection, world);
    const second = variables.resolvePreset(source, selection, {
      ...world,
      characters: "人物B",
      task: "任务B"
    });
    expect(first.preset.persona.prompt).toContain("人物A");
    expect(second.preset.persona.prompt).toContain("人物B");
    expect(second.preset.modes[0].instruction).toContain("任务B");
    expect(JSON.stringify(second.preset)).not.toContain("人物A");
  });

  it("世界包里的宏样式文本作为资料，不作二次展开", () => {
    const result = variables.resolvePreset(preset(), selection, {
      ...world,
      characters: "人物原文 {{dw.task}} {{setvar::x::y}}"
    });
    expect(result.preset.persona.prompt).toContain(
      "人物原文 {{dw.task}} {{setvar::x::y}}"
    );
  });

  it("未选择的部件及模式不参与变量验证", () => {
    expect(variables.resolvePreset(preset(), selection, world).ok).toBe(true);
    expect(
      variables.resolvePreset(
        preset(),
        { ...selection, groups: [{ groupId: "g", variantId: "unused" }] },
        world
      ).ok
    ).toBe(false);
  });

  it("空的可选世界字段展开为空并给出提示", () => {
    const result = variables.resolvePreset(preset(), selection, {
      task: "任务"
    });
    expect(result.ok).toBe(true);
    expect(result.notes).toHaveLength(5);
    expect(result.preset.groups[0].variants[0].content).toBe("\n");
  });

  it("共创者标签遵循编译语言", () => {
    expect(
      variables.resolvePreset(preset(), selection, world, { locale: "en-US" })
        .preset.persona.prompt
    ).toContain("Co-creator");
  });

  it.each([
    "{{history}}",
    "{{worldInfo}}",
    "{{prompt}}",
    "{{__proto__}}",
    "{{constructor}}",
    "{{dw.toString}}",
    "{{if::{{char}}}}",
    "{{char"
  ])("不执行或猜测 %s", (text) => {
    expect(variables.convertText(text).unsupported.length).toBeGreaterThan(0);
  });

  it("未知宏错误不包含参数值", () => {
    expect(
      variables.convertText("{{unknown::secret::sensitive-value}}").unsupported
    ).toEqual(["unknown"]);
  });

  it("支持原生占位符和酒馆注释", () => {
    expect(
      variables.convertText(
        "{{// 备注}}{{noop}}{{dw.previous}}所在{{dw.rules}}"
      ).text
    ).toBe("{{// 备注}}{{noop}}{{dw.previous}}所在{{dw.rules}}");
  });

  it("缺损的 DW 绑定阻止调用", () => {
    const source = preset();
    source.persona.prompt = "{{dw.characters";
    expect(variables.resolvePreset(source, selection, world).ok).toBe(false);
  });

  it("展开上限按真正内容计算", () => {
    const source = preset();
    source.persona.prompt = "{{dw.characters}}".repeat(4);
    const result = variables.resolvePreset(source, selection, {
      ...world,
      characters: "字".repeat(20000)
    });
    expect(result.ok).toBe(false);
    expect(result.error.message).toContain("60,000");
  });
});
