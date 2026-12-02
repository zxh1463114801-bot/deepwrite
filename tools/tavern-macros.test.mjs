import { describe, expect, it, vi } from "vitest";
import { createTavernMacros } from "../apps/desktop/src/extras/dw-preset/tavern-macros.mjs";

const engine = createTavernMacros();
describe("bounded Tavern macro engine", () => {
  it("is a serializable factory with no module dependencies", () => {
    const restored = Function(`return (${createTavernMacros.toString()})()`)();
    expect(restored.evaluate("Hi {{USER}}", { resolve: () => "Reader" })).toBe(
      "Hi Reader"
    );
  });
  it("supports official variable, reverse, newline and scoped examples", () => {
    expect(
      engine.evaluate(
        "{{setvar::myvar}}Hello {{user}}!{{/setvar}}{{getvar::myvar}}",
        { resolve: () => "Reader" }
      )
    ).toBe("Hello Reader!");
    expect(
      engine.evaluate(
        "{{setvar::n::3}}{{incvar n}}/{{decvar::n}}/{{reverse::abc}}{{newline::2}}"
      )
    ).toBe("4/3/cba\n\n");
    expect(
      engine.evaluate(
        "{{setvar::outer}}before {{setvar::inner}}nested{{/setvar}} after{{/setvar}}{{.outer}} | {{.inner}}"
      )
    ).toBe("before  after | nested");
  });
  it("runs nested arguments inside-out and siblings left-to-right without splitting returned delimiters", () => {
    const local = new Map();
    expect(
      engine.evaluate(
        "{{setvar::key::target}}{{setvar::{{getvar::key}}::{{user}}}}{{getvar::target}}",
        { local, resolve: () => "a::b" }
      )
    ).toBe("a::b");
    expect(
      engine.evaluate(
        "{{setvar::n::0}}{{random::{{incvar::n}}::{{incvar::n}}}}/{{.n}}",
        { random: () => 0 }
      )
    ).toBe("1/2");
  });
  it("does not run inactive if branches, with negation and bare context/local/global conditions", () => {
    const local = new Map([["yes", "true"]]),
      global = new Map([["no", "off"]]);
    expect(
      engine.evaluate(
        "{{if .yes}}yes{{else}}{{setvar::bad::1}}{{/if}}{{if !$no}}ok{{/if}}{{if user}}hi{{/if}}",
        { local, global, resolve: () => "Reader" }
      )
    ).toBe("yesokhi");
    expect(local.has("bad")).toBe(false);
    expect(
      engine.evaluate("{{if false}}{{roll::invalid}}{{else}}safe{{/if}}")
    ).toBe("safe");
    expect(
      engine.evaluate(
        "{{if true}}A{{if false}}B{{else}}C{{/if}}{{else}}D{{/if}}"
      )
    ).toBe("AC");
  });
  it("supports scoped whitespace preservation and legacy trim", () => {
    expect(engine.evaluate("[{{#if true}}  x  {{/if}}]")).toBe("[  x  ]");
    expect(engine.evaluate("{{#setvar::x}}  x  {{/setvar}}[{{.x}}]")).toBe(
      "[  x  ]"
    );
    expect(engine.evaluate("a\n\n{{trim}}\n\nb")).toBe("ab");
    expect(engine.evaluate("{{trim}}  hi  {{/trim}}")).toBe("hi");
    expect(
      engine.evaluate(
        "{{setvar::x}}\n    first\n      second\n    third\n{{/setvar}}{{.x}}"
      )
    ).toBe("first\n  second\nthird");
  });
  it("keeps resolver and variable data opaque", () => {
    const local = new Map([["payload", "{{incvar::n}}"]]);
    expect(
      engine.evaluate("{{user}}/{{.payload}}", {
        local,
        resolve: () => "{{roll::1d6}}"
      })
    ).toBe("{{roll::1d6}}/{{incvar::n}}");
    expect(local.has("n")).toBe(false);
  });
  it("uses safe maps, JSON arrays/objects, dynamic keys and aliases", () => {
    expect(
      engine.evaluate(
        "{{setvar::__proto__::safe}}{{getvar::__proto__}}{{setvarindex::a::0::one}}{{setvarkey::o::x::two}}{{getvarindex::a::0}}{{getvarkey::o::x}}{{varexists::a}}{{flushvar::a}}{{hasvar::a}}"
      )
    ).toBe("safeonetwotruefalse");
    expect(
      engine.evaluate(
        "{{setglobalvar::x::1}}{{addglobalvar::x::2}}{{incglobalvar::x}}{{getglobalvar::x}}{{globalvarexists::x}}"
      )
    ).toBe("44true");
    expect(() => engine.evaluate("{{setvarkey::x::__proto__::bad}}")).toThrow(
      "unsafe-variable-index"
    );
    expect(() => engine.evaluate("{{setvarindex::x::100000000::bad}}")).toThrow(
      "variable-index-limit"
    );
    expect({}.bad).toBeUndefined();
  });
  it("supports escaped braces and removes comments without side effects", () => {
    expect(
      engine.evaluate("\\{{user\\}} {{// comment}}x{{//}}{{incvar::n}}{{///}}")
    ).toBe("{{user}} x");
    expect(engine.evaluate("\\{\\{user\\}\\} / \\{{user}}")).toBe(
      "{{user}} / {{user}}"
    );
    expect(engine.evaluate("{{//}}{{unsupported::secret}}{{///}}")).toBe("");
  });
  it("inspects inactive and nested macros without executing or exposing values", () => {
    const resolve = vi.fn();
    expect(
      engine.inspect("{{if false}}{{unknown::SECRET}}{{else}}{{user}}{{/if}}")
    ).toEqual({
      names: ["if", "unknown", "else", "user"],
      unsupported: ["unknown"]
    });
    expect(engine.inspect("{{bad?SECRET}}").unsupported.join()).not.toContain(
      "SECRET"
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(() => engine.evaluate("{{unknown::SECRET}}")).toThrow("unknown");
  });
  it("distinguishes random from stable pick and bounds dice", () => {
    expect(
      engine.evaluate("{{random red,blue}}/{{roll::3d6+4}}", {
        random: () => 0
      })
    ).toBe("red/7");
    const text = "{{pick::a::b::c}}/{{pick::a::b::c}}";
    expect(engine.evaluate(text, { seed: "chat", random: () => 0 })).toBe(
      engine.evaluate(text, { seed: "chat", random: () => 0.99 })
    );
    expect(() => engine.evaluate("{{roll::1001d6}}")).toThrow("invalid-dice");
    expect(() =>
      engine.evaluate("{{random::a::b}}", { random: () => 1 })
    ).toThrow("invalid-random");
  });
  it("formats dates and rejects unsupported Moment tokens", () => {
    const now = new Date(2026, 11, 2, 13, 4, 5);
    expect(
      engine.evaluate("{{datetimeformat::YYYY-MM-DD HH:mm:ss [literal]}}", {
        now
      })
    ).toBe("2026-12-02 13:04:05 literal");
    expect(
      engine.evaluate("{{weekday}}/{{isodate}}/{{isotime}}", { now })
    ).toBe("Wednesday/2026-12-02/13:04");
    expect(
      engine.evaluate("{{time::UTC+2}}", {
        now: new Date("2026-12-02T00:00:00Z")
      })
    ).toBe("2:00 AM");
    expect(() => engine.evaluate("{{datetimeformat::Q}}", { now })).toThrow(
      "unsupported-date-format"
    );
  });
  it("rejects malformed scopes, nesting, output, state and operation excess", () => {
    for (const source of [
      "{{if true}}x",
      "{{user",
      "{{else}}",
      "{{/if}}",
      "{{if true}}x{{else}}y{{else}}z{{/if}}"
    ])
      expect(() => engine.evaluate(source)).toThrow();
    expect(() =>
      engine.evaluate("{{reverse::".repeat(34) + "x" + "}}".repeat(34))
    ).toThrow("nesting-limit");
    expect(() => engine.evaluate("{{space::60000}}x")).toThrow("output-limit");
    expect(() => engine.evaluate("{{roll::1000d6}}".repeat(11))).toThrow(
      "operation-limit"
    );
    expect(() =>
      engine.evaluate("{{setvar::x::a}}", {
        local: new Map(Array.from({ length: 1000 }, (_, i) => [String(i), ""]))
      })
    ).toThrow("state-limit");
  });
  it("uses official add semantics for numeric, string and array increments", () => {
    expect(
      engine.evaluate("{{setvar::x::word}}{{incvar::x}}/{{decvar::x}}")
    ).toBe("word1/word1-1");
    expect(
      engine.evaluate(
        "{{setvar::a::[]}}{{addvar::a::first}}{{incvar::a}}{{getvar::a}}"
      )
    ).toBe('["first",1]["first",1]');
    expect(engine.evaluate("{{setvar::Upper::yes}}{{.Upper}}")).toBe("yes");
  });
  it("splits plain text while preserving full macro scope spans and exact content", () => {
    const block = "{{if true}}{{user}}{{else}}no{{/if}}";
    const text = "prefix ".repeat(6) + block + " suffix".repeat(8);
    const chunks = engine.split(text, 50);
    expect(chunks.join("")).toBe(text);
    expect(chunks.every((chunk) => chunk.length <= 50)).toBe(true);
    expect(chunks.some((chunk) => chunk.includes(block))).toBe(true);
    expect(() =>
      engine.split("{{if true}}" + "x".repeat(50) + "{{/if}}", 50)
    ).toThrow("macro-block-chunk-limit");
  });
  it("matches official scope, whitespace and literal closer semantics", () => {
    expect(engine.evaluate("{{if true}}A{{if false::B}}{{else}}C{{/if}}")).toBe(
      "A"
    );
    expect(engine.evaluate("{{setvar ::x::yes}}{{getvar::x}}")).toBe("yes");
    expect(engine.evaluate("{{#trim}}  hello  {{/trim}}")).toBe("  hello  ");
    expect(engine.evaluate("before }} after")).toBe("before }} after");
    expect(engine.inspect("{{incvarkey::x::0}}").unsupported).toEqual([
      "incvarkey"
    ]);
    expect(() => engine.evaluate("{{setvar::::value}}")).toThrow(
      "variable-key-limit"
    );
    expect(() => engine.evaluate("{{getvar::}}")).toThrow("variable-key-limit");
  });
  it("resolves zero-required-argument builtin IF conditions and legacy nested random lists", () => {
    expect(engine.evaluate("{{if noop}}Y{{else}}N{{/if}}")).toBe("N");
    expect(engine.evaluate("{{if newline}}Y{{else}}N{{/if}}")).toBe("Y");
    expect(engine.evaluate("{{if isodate}}Y{{else}}N{{/if}}")).toBe("Y");
    expect(
      engine.evaluate("{{random {{user}}}}", {
        resolve: () => "a,b",
        random: () => 0
      })
    ).toBe("a");
    expect(
      engine.evaluate("{{random {{user}}}}", {
        resolve: () => "a::b",
        random: () => 0.99
      })
    ).toBe("b");
    expect(
      engine.evaluate("{{setvar::x::{{user}}}}{{getvar::x}}", {
        resolve: () => "a::b"
      })
    ).toBe("a::b");
  });
});
