import { describe, expect, it } from "vitest";
import { createTavernVariables } from "../apps/desktop/src/extras/dw-preset/tavern-variables.mjs";
import { createTavernStateStore } from "../apps/desktop/src/extras/dw-preset/tavern-state.mjs";
import { createTavernRuntime } from "../apps/desktop/src/extras/dw-preset/tavern-runtime.mjs";

const variables = createTavernVariables();
const preset = (text) => ({
  persona: { name: "叙事者", prompt: "", dialogue: [] },
  groups: [{ id: "g", variants: [{ id: "v", content: text }] }],
  modes: [{ id: "write", instruction: "" }]
});
const selection = {
  modeId: "write",
  groups: [{ groupId: "g", variantId: "v" }]
};
const world = { task: "观察灯塔", characters: "林舟", previous: "前文资料" };
function compile(source, picked, input, options) {
  const result = variables.resolvePreset(source, picked, input, options);
  if (result.ok && result.state) options.commitMacroState?.(result.state);
  return result;
}
function fakeIO() {
  let data;
  const writes = [];
  return {
    writes,
    directory: "/profile/config/tavern-macros",
    join: (...parts) => parts.join("/"),
    dirname: (file) => file.slice(0, file.lastIndexOf("/")),
    async lstat(file) {
      if (file.endsWith("state.json") && data === undefined)
        throw Object.assign(new Error("absent"), { code: "ENOENT" });
      return {
        isSymbolicLink: () => false,
        isDirectory: () => !file.endsWith("state.json"),
        isFile: () => file.endsWith("state.json"),
        nlink: 1,
        size: 100
      };
    },
    async readFile() {
      if (data === undefined)
        throw Object.assign(new Error("absent"), { code: "ENOENT" });
      return data;
    },
    async writeJsonAtomic(file, value) {
      writes.push(file);
      data = JSON.stringify(value);
    }
  };
}

describe("酒馆宏运行上下文与事务", () => {
  it("跨部件按搭配实际顺序求值，嵌套变量与条件共享当次状态", () => {
    const source = preset("{{getvar::mood}}{{if .enabled}}/{{dw.task}}{{/if}}");
    source.groups.push({
      id: "init",
      variants: [
        {
          id: "v",
          content: "{{setvar::mood::{{char}}}}{{setvar::enabled::true}}"
        }
      ]
    });
    const picked = {
      ...selection,
      groups: [{ groupId: "init", variantId: "v" }, ...selection.groups]
    };
    const result = variables.resolvePreset(source, picked, world);
    expect(result.ok).toBe(true);
    expect(result.preset.groups[0].variants[0].content).toBe("叙事者/观察灯塔");
    expect(result.notes.some((note) => note.includes("预览"))).toBe(true);
  });
  it("真实历史只读取可见文字，不读取思考或工具参数，任务不冒充上一条用户消息", () => {
    const source = preset(
      "{{input}}|{{lastMessage}}|{{lastUserMessage}}|{{lastCharMessage}}|{{model}}|{{maxContextTokens}}"
    );
    const history = [
      { role: "user", content: "历史问题" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "private" },
          { type: "text", text: "历史答复 {{setvar::bad::x}}" }
        ]
      },
      { role: "toolResult", content: "tool secret" },
      {
        role: "assistant",
        content: [{ type: "toolCall", arguments: { secret: "hidden" } }]
      }
    ];
    const result = variables.resolvePreset(source, selection, world, {
      history,
      model: { id: "synthetic-model", contextWindow: 32000 }
    });
    expect(result.preset.groups[0].variants[0].content).toBe(
      "观察灯塔|历史答复 {{setvar::bad::x}}|历史问题|历史答复 {{setvar::bad::x}}|synthetic-model|32000"
    );
    expect(result.state.local).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("private");
    expect(JSON.stringify(result)).not.toContain("hidden");
  });
  it("缺失来源与扩展明确提示，不把前文冒充聊天历史", () => {
    const result = variables.resolvePreset(
      preset(
        "{{persona}}|{{lastUserMessage}}|{{lastMessage}}|{{hasExtension::missing}}|{{outlet::notes}}"
      ),
      selection,
      world
    );
    expect(result.ok).toBe(true);
    expect(result.preset.groups[0].variants[0].content).toBe("|||false|");
    expect(result.notes).toHaveLength(5);
  });
  it("数据从变量读回后不再次求值，失败不改变输入快照", () => {
    const state = {
      local: [["payload", "{{incglobalvar::counter}}"]],
      global: []
    };
    const result = variables.resolvePreset(
      preset("{{getvar::payload}}"),
      selection,
      world,
      { macroState: state }
    );
    expect(result.preset.groups[0].variants[0].content).toBe(
      "{{incglobalvar::counter}}"
    );
    const failed = variables.resolvePreset(
      preset("{{setvar::payload::changed}}{{dw.unknown}}"),
      selection,
      world,
      { macroState: state }
    );
    expect(failed.ok).toBe(false);
    expect(state).toEqual({
      local: [["payload", "{{incglobalvar::counter}}"]],
      global: []
    });
  });
  it("正式调用持久化并隔离会话；试运行与预览均不写正式状态", async () => {
    const io = fakeIO(),
      runtime = createTavernRuntime(createTavernStateStore, compile, io);
    const source = preset("{{incvar::n}}/{{incglobalvar::g}}");
    const run = (sessionId, test = false) =>
      runtime.run(source, selection, world, { sessionId, test });
    expect((await run("a")).preset.groups[0].variants[0].content).toBe("1/1");
    expect((await run("a")).preset.groups[0].variants[0].content).toBe("2/2");
    expect((await run("b")).preset.groups[0].variants[0].content).toBe("1/3");
    expect((await run("a", true)).preset.groups[0].variants[0].content).toBe(
      "1/1"
    );
    expect((await run("a", true)).preset.groups[0].variants[0].content).toBe(
      "1/1"
    );
    expect(io.writes).toHaveLength(3);
    const reopened = createTavernRuntime(createTavernStateStore, compile, io);
    expect(
      (await reopened.run(source, selection, world, { sessionId: "a" })).preset
        .groups[0].variants[0].content
    ).toBe("3/4");
  });
  it("状态目录缺失不回退到工作目录，损坏与符号链接均拒绝写入", async () => {
    const source = preset("{{incvar::n}}");
    const ephemeral = createTavernRuntime(createTavernStateStore, compile);
    expect((await ephemeral.run(source, selection, world)).ok).toBe(true);
    const io = fakeIO();
    io.readFile = async () => "broken sensitive contents";
    expect(
      (
        await createTavernRuntime(createTavernStateStore, compile, io).run(
          source,
          selection,
          world
        )
      ).error.message
    ).toContain("损坏");
    expect(io.writes).toHaveLength(0);
    io.lstat = async () => ({ isSymbolicLink: () => true });
    expect(
      (
        await createTavernRuntime(createTavernStateStore, compile, io).run(
          source,
          selection,
          world
        )
      ).ok
    ).toBe(false);
    expect(io.writes).toHaveLength(0);
  });
  it("原生无宏预设不读取宏状态文件", async () => {
    const io = fakeIO();
    io.lstat = async () => {
      throw new Error("should not read");
    };
    const result = await createTavernRuntime(
      createTavernStateStore,
      compile,
      io
    ).run(preset("纯文本"), selection, world);
    expect(result.ok).toBe(true);
  });
  it("兼容 UTC 旧写法并提示随机与时钟值会重新求值", () => {
    const result = variables.resolvePreset(
      preset("{{time_UTC+8}}/{{random::a::b}}"),
      selection,
      world,
      { now: new Date("2026-12-02T00:00:00Z"), random: () => 0 }
    );
    expect(result.ok).toBe(true);
    expect(result.preset.groups[0].variants[0].content).toBe("8:00 AM/a");
    expect(result.notes.some((note) => note.includes("随机和时间"))).toBe(true);
  });
});
