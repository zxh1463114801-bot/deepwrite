import { it, expect } from "vitest";
import { createTavernImporter } from "../apps/desktop/src/extras/dw-preset/tavern-import.mjs";
import { createTavernVariables } from "../apps/desktop/src/extras/dw-preset/tavern-variables.mjs";
const variables = {
  convertText: (text) => ({
    text,
    bindings: [],
    unsupported: text.includes("{{evil}}") ? ["evil"] : []
  })
};
const importer = createTavernImporter(variables);
const fixture = (
  prompts,
  order = prompts.map((p) => ({ identifier: p.identifier, enabled: true }))
) => ({
  api_key: "SECRET_VALUE",
  prompts,
  prompt_order: [{ character_id: 100001, order }]
});
it("follows authoritative order, labels roles and omits setting values", () => {
  const result = importer.convert(
    fixture(
      [
        { identifier: "b", role: "assistant", content: "B" },
        { identifier: "a", content: "A" }
      ],
      [
        { identifier: "a", enabled: true },
        { identifier: "b", enabled: true }
      ]
    )
  );
  expect(result.preset.groups[0].variants[0].content).toBe(
    "A\n\n[原消息角色：assistant]\nB"
  );
  expect(result.preset.modes[0].selection).toEqual({ part_1: "imported" });
  expect(JSON.stringify(result)).not.toContain("SECRET_VALUE");
  expect(result.report.ignoredSettings).toContain("api_key");
});
it("recognizes PM exports and native passthrough", () => {
  for (const type of ["full", "character"]) {
    const data = {
      prompts: [{ identifier: "a", content: "A" }],
      prompt_order: [{ identifier: "a", enabled: true }]
    };
    const result = importer.convert({ version: 1, type, data });
    expect(result.report.source).toBe(`prompt-manager:${type}`);
    expect(result.preset.groups[0].variants[0].content).toBe("A");
  }
  expect(importer.convert({ format: "deepwrite.dw-preset" })).toBeNull();
});
it("does not evaluate disabled or unordered prompts", () => {
  expect(
    importer.convert(
      fixture(
        [{ identifier: "a", content: "{{evil}}" }, { identifier: "b" }],
        [{ identifier: "a", enabled: false }]
      )
    ).report.disabled
  ).toEqual(["a", "b"]);
});
it("deduplicates marker fields and explains unavailable contexts", () => {
  const result = importer.convert(
    fixture(
      [
        "charDescription",
        "charPersonality",
        "personaDescription",
        "dialogueExamples"
      ].map((identifier) => ({ identifier, marker: true }))
    )
  );
  expect(result.preset.groups[0].variants[0].content).toBe("{{dw.characters}}");
  expect(result.report.warnings.length).toBe(4);
  expect(result.preset.description).toContain("缺用户 Persona");
  expect(result.preset.description).toContain("缺对白例子");
  expect(result.preset.description).toContain("marker 已合并");
  expect(result.preset.description.length).toBeLessThanOrEqual(500);
});
it("rejects ambiguous, dangling and duplicate orders", () => {
  expect(() =>
    importer.convert({
      prompts: [],
      prompt_order: [{ order: [] }, { order: [] }]
    })
  ).toThrow();
  expect(() =>
    importer.convert(fixture([{ identifier: "a" }, { identifier: "a" }]))
  ).toThrow();
  expect(() =>
    importer.convert(fixture([], [{ identifier: "missing", enabled: true }]))
  ).toThrow();
  expect(() =>
    importer.convert(
      fixture(
        [{ identifier: "a" }],
        [
          { identifier: "a", enabled: true },
          { identifier: "a", enabled: true }
        ]
      )
    )
  ).toThrow();
});
it("rejects incompatible active injection, unknown markers/macros and types", () => {
  for (const p of [
    { injection_position: 1 },
    { injection_position: 2 },
    { injection_trigger: [1] },
    { content: "{{evil}}" },
    { marker: true },
    { enabled: "yes" },
    { content: 1 }
  ])
    expect(() =>
      importer.convert(fixture([{ identifier: "unknown", ...p }]))
    ).toThrow();
  for (const identifier of ["constructor", "__proto__", "toString"])
    expect(() =>
      importer.convert(fixture([{ identifier, marker: true }]))
    ).toThrow();
  expect(() =>
    importer.convert(
      fixture([{ identifier: "a" }], [{ identifier: "a", enabled: 1 }])
    )
  ).toThrow();
});
it("keeps canonical variable bindings whole at chunk boundaries with real variables", () => {
  const real = createTavernImporter(createTavernVariables());
  for (const offset of [19998, 19999, 20000]) {
    const result = real.convert(
      fixture([
        {
          identifier: "a",
          content: "x".repeat(offset) + "{{description}}" + "y".repeat(100)
        }
      ])
    );
    const parts = result.preset.groups.map((g) => g.variants[0].content);
    expect(parts.join("")).toBe(
      "x".repeat(offset) + "{{dw.characters}}" + "y".repeat(100)
    );
    expect(parts.some((part) => part.includes("{{dw.characters}}"))).toBe(true);
    expect(result.report.bindings.length).toBe(1);
  }
});
it("chunks without text loss or broken surrogate and rejects aggregate overflow", () => {
  const text = "x".repeat(19999) + "😀" + "y".repeat(20001);
  const groups = importer.convert(fixture([{ identifier: "a", content: text }]))
    .preset.groups;
  expect(groups.every((g) => g.variants[0].content.length <= 20000)).toBe(true);
  expect(groups.map((g) => g.variants[0].content).join("")).toBe(text);
  expect(() =>
    importer.convert(fixture([{ identifier: "a", content: "x".repeat(58000) }]))
  ).toThrow("58000");
});
it("serializes factory without closure dependencies", () => {
  const cloned = new Function(`return (${createTavernImporter.toString()})`)()(
    variables
  );
  expect(
    cloned.convert(fixture([{ identifier: "a", content: "A" }])).preset.format
  ).toBe("deepwrite.dw-preset");
});

it("imports a scoped conditional intact at a chunk boundary and preserves surrogate pairs", () => {
  const real = createTavernImporter(createTavernVariables());
  for (const text of [
    "x".repeat(19990) +
      "{{if true}}included{{else}}omitted{{/if}}" +
      "y".repeat(80),
    "x".repeat(19999) + "😀" + "y".repeat(20001)
  ]) {
    const result = real.convert(fixture([{ identifier: "a", content: text }]));
    const parts = result.preset.groups.map((g) => g.variants[0].content);
    expect(parts.join("")).toBe(text);
    expect(
      parts.every(
        (part) => part.length <= 20000 && !/[\uD800-\uDBFF]$/.test(part)
      )
    ).toBe(true);
    for (const part of parts)
      expect(createTavernVariables().convertText(part).unsupported).toEqual([]);
  }
});

it("accepts runtime variable programs without copying connection secrets", () => {
  const real = createTavernImporter(createTavernVariables());
  const result = real.convert(
    fixture([
      {
        identifier: "a",
        content:
          "{{setvar::name::{{char}}}}{{if .name}}{{getvar::name}}{{/if}}{{random::a::b}}"
      }
    ])
  );
  expect(result.report.runtimeMacros).toContain("setvar");
  expect(result.report.runtimeMacros).toContain("random");
  expect(result.preset.description).toContain("新引擎");
  expect(JSON.stringify(result)).not.toContain("SECRET_VALUE");
});
