import { describe, expect, it } from "vitest";
import { createTavernStateStore } from "../apps/desktop/src/extras/dw-preset/tavern-state.mjs";

const set = (local, global = []) => ({ local, global });
describe("Tavern macro state", () => {
  it("serializes concurrent increments and isolates local scopes across restarts", async () => {
    let disk;
    const host = {
      read: async () => disk,
      write: async (value) => {
        disk = structuredClone(value);
      }
    };
    const store = createTavernStateStore(host);
    await Promise.all(
      Array.from({ length: 30 }, () =>
        store.run("a", async (snapshot, update) => {
          const count = Number(new Map(snapshot.global).get("count") ?? 0);
          await Promise.resolve();
          update(set([["__proto__", "safe"]], [["count", String(count + 1)]]));
          return { ok: true };
        })
      )
    );
    const restarted = createTavernStateStore(host);
    await restarted.run("a", (snapshot) => {
      expect(snapshot).toEqual(set([["__proto__", "safe"]], [["count", "30"]]));
    });
    await restarted.run("b", (snapshot) => {
      expect(snapshot).toEqual(set([], [["count", "30"]]));
    });
  });
  it("only commits a valid staged update on success and recovers after throws", async () => {
    const store = createTavernStateStore();
    const result = { ok: true, value: "unchanged" };
    expect(
      await store.run("s", (_, update) => {
        update(set([["x", "1"]]));
        return result;
      })
    ).toBe(result);
    await store.run("s", (_, update) => {
      update(set([["x", "2"]]));
      return { ok: false };
    });
    await expect(
      store.run("s", (_, update) => {
        update(set([["x", "3"]]));
        throw new Error("compiler");
      })
    ).rejects.toThrow("compiler");
    await store.run("s", (snapshot) => {
      snapshot.local[0][1] = "mutated";
      return { ok: true };
    });
    await store.run("s", (snapshot) => {
      expect(snapshot.local).toEqual([["x", "1"]]);
    });
  });
  it("does not write previews", async () => {
    let writes = 0;
    const store = createTavernStateStore({
      write: async () => {
        writes++;
      }
    });
    await store.run(
      "s",
      (_, update) => {
        update(set([["x", "preview"]]));
        return { ok: true };
      },
      { commit: false }
    );
    expect(writes).toBe(0);
    await store.run("s", (snapshot) => expect(snapshot.local).toEqual([]));
  });
  it.each([
    null,
    "json",
    { version: 2, global: [], locals: [] },
    {
      version: 1,
      global: [
        ["x", "1"],
        ["x", "2"]
      ],
      locals: []
    },
    {
      version: 1,
      global: [],
      locals: [
        ["s", []],
        ["s", []]
      ]
    }
  ])("rejects corrupt persisted data without writes: %j", async (disk) => {
    let writes = 0;
    const store = createTavernStateStore({
      read: async () => disk,
      write: async () => {
        writes++;
      }
    });
    await expect(store.run("s", () => ({ ok: true }))).rejects.toThrow(
      "Invalid"
    );
    expect(writes).toBe(0);
  });
  it("enforces entry, scope, combined and persisted byte bounds", async () => {
    const store = createTavernStateStore();
    for (const value of [
      set([["x".repeat(513), "v"]]),
      set([["x", "v".repeat(60001)]]),
      set([["x", "a".repeat(30000)]], [["y", "b".repeat(30000)]]),
      set([
        ["x", "1"],
        ["x", "2"]
      ])
    ]) {
      await expect(
        store.run("s", (_, update) => {
          update(value);
          return { ok: true };
        })
      ).rejects.toThrow("Invalid");
    }
    await expect(store.run("s".repeat(401), () => ({}))).rejects.toThrow(
      "Invalid"
    );
    const disk = {
      version: 1,
      global: [],
      locals: Array.from({ length: 20 }, (_, i) => [
        String(i),
        [["x", "汉".repeat(59000)]]
      ])
    };
    await expect(
      createTavernStateStore({ read: async () => disk }).run("s", () => ({}))
    ).rejects.toThrow("Invalid");
  });
});
