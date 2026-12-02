export function createTavernStateStore({ read, write } = {}) {
  let memory;
  let queue = Promise.resolve();
  const invalid = () => {
    throw new Error("Invalid Tavern macro state.");
  };
  const scopeKey = (scope) => {
    if (typeof scope !== "string" || !scope.length || scope.length > 400)
      invalid();
    return scope;
  };
  const entries = (value) => {
    if (!Array.isArray(value)) invalid();
    const seen = new Set();
    return value.map((entry) => {
      if (!Array.isArray(entry) || entry.length !== 2) invalid();
      const [key, text] = entry;
      if (
        typeof key !== "string" ||
        !key.length ||
        key.length > 512 ||
        seen.has(key) ||
        typeof text !== "string" ||
        text.length > 60000
      )
        invalid();
      seen.add(key);
      return [key, text];
    });
  };
  const size = (value) =>
    value.reduce((total, [key, text]) => total + key.length + text.length, 0);
  const pair = (value) => {
    if (!value || typeof value !== "object") invalid();
    const result = {
      local: entries(value.local),
      global: entries(value.global)
    };
    if (size(result.local) + size(result.global) > 60000) invalid();
    return result;
  };
  const durable = (value) => {
    if (value === undefined) return { version: 1, global: [], locals: [] };
    if (
      !value ||
      typeof value !== "object" ||
      value.version !== 1 ||
      !Array.isArray(value.locals)
    )
      invalid();
    const global = entries(value.global);
    if (size(global) > 60000) invalid();
    const seen = new Set();
    const locals = value.locals.map((entry) => {
      if (!Array.isArray(entry) || entry.length !== 2) invalid();
      const scope = scopeKey(entry[0]);
      if (seen.has(scope)) invalid();
      seen.add(scope);
      return [scope, pair({ local: entry[1], global }).local];
    });
    const result = { version: 1, global, locals };
    if (new TextEncoder().encode(JSON.stringify(result)).length > 1048576)
      invalid();
    return result;
  };
  return {
    run(scope, operation, { commit = true } = {}) {
      const run = queue.then(async () => {
        scopeKey(scope);
        const state = durable(read ? await read() : memory);
        const snapshot = pair({
          local: new Map(state.locals).get(scope) ?? [],
          global: state.global
        });
        let staged;
        const result = await operation(snapshot, (value) => {
          staged = pair(value);
        });
        if (commit && result?.ok === true && staged) {
          const locals = new Map(state.locals);
          locals.set(scope, staged.local);
          const next = durable({
            version: 1,
            global: staged.global,
            locals: [...locals]
          });
          if (write) await write(next);
          memory = next;
        }
        return result;
      });
      queue = run.catch(() => undefined);
      return run;
    }
  };
}
