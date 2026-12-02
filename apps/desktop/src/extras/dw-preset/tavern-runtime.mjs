export function createTavernRuntime(createStore, compile, io = {}) {
  const directory = io.directory;
  const file = directory ? io.join(directory, "state.json") : undefined;
  const validate = async () => {
    for (const folder of [
      io.dirname(io.dirname(directory)),
      io.dirname(directory),
      directory
    ]) {
      try {
        const stat = await io.lstat(folder);
        if (stat.isSymbolicLink() || !stat.isDirectory())
          throw new Error("酒馆变量状态目录不是普通目录。");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    try {
      const stat = await io.lstat(file);
      if (
        stat.isSymbolicLink() ||
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 1048576
      )
        throw new Error("酒馆变量状态文件无效或超过 1 MiB。");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  };
  const store = createStore(
    directory
      ? {
          async read() {
            await validate();
            let text;
            try {
              text = await io.readFile(file, "utf8");
            } catch (error) {
              if (error.code === "ENOENT") return undefined;
              throw error;
            }
            try {
              return JSON.parse(text);
            } catch {
              throw new Error("酒馆变量状态文件损坏，未覆盖原文件。");
            }
          },
          async write(state) {
            await validate();
            await io.writeJsonAtomic(file, state);
          }
        }
      : {}
  );
  const testStore = createStore();
  return {
    async run(preset, selection, world, options = {}) {
      const { test = false, sessionId = "dw-preset-test" } = options;
      const texts = [
        preset.persona.prompt,
        ...preset.persona.dialogue.map((turn) => turn.text),
        ...selection.groups.flatMap(
          (picked) =>
            preset.groups
              .find((group) => group.id === picked.groupId)
              ?.variants.filter((variant) => variant.id === picked.variantId)
              .map((variant) => variant.content) ?? []
        ),
        preset.modes.find((mode) => mode.id === selection.modeId)
          ?.instruction ?? ""
      ];
      if (
        !texts.some(
          (text) =>
            text.includes("{{") ||
            text.includes("\\{") ||
            /<(?:USER|BOT|CHAR|GROUP|CHARIFNOTGROUP)>/iu.test(text)
        )
      )
        return compile(preset, selection, world, options);
      try {
        return await (test ? testStore : store).run(
          sessionId,
          (snapshot, update) =>
            compile(preset, selection, world, {
              ...options,
              macroState: snapshot,
              commitMacroState: update
            }),
          { commit: !test }
        );
      } catch (error) {
        return {
          ok: false,
          error: { code: "tavern_state_invalid", message: error.message }
        };
      }
    }
  };
}
