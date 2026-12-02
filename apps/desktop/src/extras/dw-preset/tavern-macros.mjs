export function createTavernMacros() {
  const contexts = new Set(
    "char user description personality scenario input persona mesexamples mesexamplesraw summary lastmessage lastusermessage lastcharmessage lastmessageid firstincludedmessageid lastswipeid swipeid swipes model maxcontext maxcontexttokens systemprompt authorsnote original chatid charversion group groupnotmuted charifnotgroup charprompt charjailbreak charname username outlet hasextension dw.rules dw.characters dw.entries dw.state dw.previous dw.task dw.persona.name dw.user".split(
      " "
    )
  );
  const builtins = new Set(
    "if else // comment noop newline space trim reverse random pick roll date time weekday isodate isotime datetimeformat".split(
      " "
    )
  );
  const aliases = new Map(
    Object.entries({
      varexists: "hasvar",
      globalvarexists: "hasglobalvar",
      flushvar: "deletevar",
      flushglobalvar: "deleteglobalvar",
      setvarindex: "setvarkey",
      getvarindex: "getvarkey",
      setglobalvarindex: "setglobalvarkey",
      getglobalvarindex: "getglobalvarkey"
    })
  );
  const variable = /^(get|set|add|inc|dec|has|delete)(global)?var(key)?$/;
  const fail = (label) => {
    throw new Error(`Tavern macro: ${label}`);
  };
  const bounded = (value) => {
    const result = String(value ?? "");
    if (result.length > 60000) fail("output-limit");
    return result;
  };
  const safe = (name) =>
    /^[a-z][a-z0-9_.-]{0,79}$/.test(name) || name === "//"
      ? name
      : "invalid-name";
  const short = (name) => /^[.$][\w.-]+$/.test(name) && !name.startsWith("dw.");
  function parse(text) {
    if (typeof text !== "string" || text.length > 60000) fail("input-limit");
    let at = 0,
      count = 0;
    function scan(depth, header = false) {
      if (depth > 32) fail("nesting-limit");
      const out = [];
      let literal = "";
      const flush = () => {
        if (literal) out.push(literal);
        literal = "";
      };
      while (at < text.length) {
        if (text.startsWith("\\{\\{", at) || text.startsWith("\\}\\}", at)) {
          literal += text[at + 1].repeat(2);
          at += 4;
          continue;
        }
        if (text[at] === "\\" && text.startsWith("{{", at + 1)) {
          const end = text.indexOf("}}", at + 3);
          if (end < 0) {
            literal += "{{";
            at += 3;
            continue;
          }
          literal += text.slice(at + 1, end + 2).replace(/\\(?=\})/g, "");
          at = end + 2;
          continue;
        }
        if (text[at] === "\\" && text.startsWith("}}", at + 1)) {
          literal += "}}";
          at += 3;
          continue;
        }
        if (text.startsWith("}}", at)) {
          if (!header) {
            literal += "}}";
            at += 2;
            continue;
          }
          flush();
          at += 2;
          return out;
        }
        if (text.startsWith("{{", at)) {
          flush();
          const offset = at;
          at += 2;
          if (++count > 10000) fail("operation-limit");
          const parts = scan(depth + 1, true),
            first = typeof parts[0] === "string" ? parts.shift() : "";
          const match = /^\s*(#?)(\/{2,}|\/?[\w.$-]+)([\s\S]*)$/.exec(first);
          if (!match) fail("invalid-name");
          const name = match[2].toLowerCase(),
            preserve = Boolean(match[1]);
          let rest = match[3],
            delimiter = false;
          if (/^\s*::/.test(rest)) {
            rest = rest.replace(/^\s*::/, "");
            delimiter = true;
          } else if (/^\s+/.test(rest)) rest = rest.replace(/^\s+/, "");
          else if (rest.startsWith(":")) rest = rest.slice(1).trimStart();
          else if (rest.trim()) fail("invalid-arguments");
          const args = [[]];
          for (const part of [rest, ...parts]) {
            if (typeof part !== "string") {
              args.at(-1).push(part);
              continue;
            }
            part.split("::").forEach((piece, index) => {
              if (index) {
                delimiter = true;
                args.push([]);
              }
              if (piece) args.at(-1).push(piece);
            });
          }
          if (!rest && !parts.length && !delimiter) args.length = 0;
          out.push({
            name,
            args,
            preserve,
            offset,
            end: at,
            rawName: match[2]
          });
          continue;
        }
        literal += text[at++];
      }
      if (header) fail("unclosed-macro");
      flush();
      return out;
    }
    function scopes(nodes, depth = 0) {
      if (depth > 32) fail("nesting-limit");
      const out = [],
        pairs = new Map(),
        pending = new Map();
      for (let i = 0; i < nodes.length; i++) {
        const item = nodes[i];
        if (typeof item === "string") continue;
        const closing = item.name.startsWith("/") && item.name !== "//";
        const name = closing
          ? /^\/{3,}$/.test(item.name)
            ? "//"
            : item.name.slice(1)
          : item.name;
        if (!pending.has(name)) pending.set(name, []);
        if (closing) {
          const start = pending.get(name).pop();
          if (start !== undefined) pairs.set(start, i);
        } else if (name !== "if" || item.args.length === 1)
          pending.get(name).push(i);
      }
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (typeof node === "string") {
          out.push(node);
          continue;
        }
        node.args = node.args.map((arg) => scopes(arg, depth + 1));
        if (node.name.startsWith("/") && node.name !== "//")
          fail("unexpected-scope-close");
        const end = pairs.get(i);
        if (end !== undefined) {
          node.body = scopes(nodes.slice(i + 1, end), depth + 1);
          node.end = nodes[end].end;
          i = end;
        }
        if (node.name === "if" && !node.body && node.args.length < 2)
          fail("unclosed-if");
        out.push(node);
      }
      return out;
    }
    return scopes(scan(0));
  }
  function inspect(text) {
    const names = new Set(),
      unsupported = new Set();
    try {
      const visit = (nodes, inIf = false) =>
        nodes.forEach((node) => {
          if (typeof node === "string") return;
          let name = aliases.get(node.name) ?? node.name;
          if (short(name)) name = name[0] === "." ? "getvar" : "getglobalvar";
          names.add(safe(name));
          const variableMatch = variable.exec(name);
          if (
            !contexts.has(name) &&
            !builtins.has(name) &&
            (!variableMatch ||
              (variableMatch[3] && !["get", "set"].includes(variableMatch[1])))
          )
            unsupported.add(safe(name));
          if (name === "else" && !inIf) unsupported.add("unexpected-else");
          if (name === "//" || name === "comment" || name === "noop") return;
          node.args.forEach((arg) => visit(arg, inIf || name === "if"));
          if (node.body) visit(node.body, inIf || name === "if");
        });
      visit(parse(text));
    } catch (error) {
      unsupported.add(error.message.replace("Tavern macro: ", ""));
    }
    return { names: [...names], unsupported: [...unsupported] };
  }
  function evaluate(text, env = {}) {
    const ast = parse(text),
      report = inspect(text);
    if (report.unsupported.length) fail(report.unsupported[0]);
    const local = env.local ?? new Map(),
      global = env.global ?? new Map();
    if (!(local instanceof Map) || !(global instanceof Map))
      fail("invalid-variable-scope");
    let operations = 0;
    const tick = () => {
      if (++operations > 10000) fail("operation-limit");
    };
    function write(map, key, value) {
      if (!key.length || key.length > 512) fail("variable-key-limit");
      const next = bounded(value);
      let size = key.length + next.length;
      for (const scope of [local, global]) {
        if (scope.size >= 1000 && !map.has(key)) fail("state-limit");
        for (const [k, v] of scope)
          if (scope !== map || k !== key)
            size += String(k).length + String(v).length;
      }
      if (size > 120000) fail("state-limit");
      map.set(key, next);
    }
    const truthy = (value) =>
      !["", "false", "off", "0"].includes(value.toLowerCase());
    const random = () => {
      const n = (env.random ?? Math.random)();
      if (!Number.isFinite(n) || n < 0 || n >= 1) fail("invalid-random");
      return n;
    };
    function format(pattern, date, utc = false) {
      const get = (field) => date[`${utc ? "getUTC" : "get"}${field}`](),
        pad = (n, length = 2) => String(n).padStart(length, "0");
      const months =
          "January February March April May June July August September October November December".split(
            " "
          ),
        days = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(
          " "
        );
      const year = get("FullYear"),
        month = get("Month"),
        day = get("Date"),
        hour = get("Hours"),
        minute = get("Minutes"),
        zone = utc ? 0 : -date.getTimezoneOffset();
      const z = `${zone < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(zone) / 60))}:${pad(Math.abs(zone) % 60)}`;
      const tokens = {
        YYYY: year,
        YY: pad(year % 100),
        MMMM: months[month],
        MMM: months[month].slice(0, 3),
        MM: pad(month + 1),
        M: month + 1,
        DD: pad(day),
        D: day,
        dddd: days[get("Day")],
        ddd: days[get("Day")].slice(0, 3),
        dd: days[get("Day")].slice(0, 2),
        d: get("Day"),
        HH: pad(hour),
        H: hour,
        hh: pad(hour % 12 || 12),
        h: hour % 12 || 12,
        mm: pad(minute),
        m: minute,
        ss: pad(get("Seconds")),
        s: get("Seconds"),
        SSS: pad(get("Milliseconds"), 3),
        A: hour < 12 ? "AM" : "PM",
        a: hour < 12 ? "am" : "pm",
        Z: z,
        ZZ: z.replace(":", ""),
        X: Math.floor(date.getTime() / 1000),
        x: date.getTime()
      };
      const expanded = {
          LT: "h:mm A",
          LTS: "h:mm:ss A",
          L: "MM/DD/YYYY",
          LL: "MMMM D, YYYY",
          LLL: "MMMM D, YYYY h:mm A",
          LLLL: "dddd, MMMM D, YYYY h:mm A"
        },
        keys = [...Object.keys(tokens), ...Object.keys(expanded)].sort(
          (a, b) => b.length - a.length
        );
      let out = "";
      for (let i = 0; i < pattern.length;) {
        if (pattern[i] === "[") {
          const end = pattern.indexOf("]", i + 1);
          if (end < 0) fail("unsupported-date-format");
          out += pattern.slice(i + 1, end);
          i = end + 1;
          continue;
        }
        const token = keys.find((key) => pattern.startsWith(key, i));
        if (token) {
          out +=
            token in expanded
              ? format(expanded[token], date, utc)
              : tokens[token];
          i += token.length;
        } else {
          if (/[A-Za-z]/.test(pattern[i])) fail("unsupported-date-format");
          out += pattern[i++];
        }
      }
      return out;
    }
    function trimScoped(content) {
      const lines = content.split("\n"),
        first = lines.find((line) => line.trim()),
        indent = first?.match(/^[ \t]*/)[0].length ?? 0;
      return lines
        .map((line) =>
          line.match(/^[ \t]*/)[0].length >= indent
            ? line.slice(indent)
            : line.trimStart()
        )
        .join("\n")
        .trim();
    }
    function run(nodes) {
      let out = "",
        trimNext = false;
      for (const node of nodes) {
        tick();
        if (typeof node === "string") {
          out = bounded(out + (trimNext ? node.replace(/^[\r\n]+/, "") : node));
          trimNext = false;
          continue;
        }
        if (node.name === "trim" && !node.body && !node.args.length) {
          out = out.replace(/[\r\n]+$/, "");
          trimNext = true;
          continue;
        }
        out = bounded(out + call(node));
      }
      return out;
    }
    function call(node) {
      const name = aliases.get(node.name) ?? node.name;
      if (name === "//" || name === "comment" || name === "noop") return "";
      if (name === "if") {
        if (node.args.length !== (node.body ? 1 : 2))
          fail("invalid-if-arguments");
        let condition = run(node.args[0]).trim();
        const inverted = condition.startsWith("!");
        if (inverted) condition = condition.slice(1).trim();
        if (short(condition))
          condition = String(
            (condition[0] === "." ? local : global).get(condition.slice(1)) ??
              ""
          );
        else if (contexts.has(condition.toLowerCase()))
          condition = bounded(env.resolve?.(condition.toLowerCase(), []) ?? "");
        else if (
          [
            "noop",
            "space",
            "newline",
            "date",
            "time",
            "weekday",
            "isodate",
            "isotime",
            "random",
            "pick"
          ].includes(condition.toLowerCase())
        )
          condition = call({
            name: condition.toLowerCase(),
            rawName: condition,
            args: [],
            offset: node.offset
          });
        const body = node.body ?? node.args[1],
          split = body.findIndex(
            (part) => typeof part !== "string" && part.name === "else"
          );
        if (
          split >= 0 &&
          body
            .slice(split + 1)
            .some((part) => typeof part !== "string" && part.name === "else")
        )
          fail("duplicate-else");
        const yes = truthy(condition) !== inverted,
          result = run(
            yes
              ? split < 0
                ? body
                : body.slice(0, split)
              : split < 0
                ? []
                : body.slice(split + 1)
          );
        return node.preserve ? result : trimScoped(result);
      }
      const args = node.args.map((arg) => run(arg).trim());
      if (node.body) {
        const content = run(node.body);
        args.push(node.preserve ? content : trimScoped(content));
      }
      const arity = (min, max = min) => {
        if (args.length < min || args.length > max)
          fail(`invalid-arguments:${safe(name)}`);
      };
      if (short(name)) {
        arity(0);
        return bounded(
          (name[0] === "." ? local : global).get(node.rawName.slice(1)) ?? ""
        );
      }
      if (contexts.has(name))
        return bounded(
          env.resolve?.(name, args) ?? (name === "hasextension" ? "false" : "")
        );
      const match = variable.exec(name);
      if (match) {
        const [, action, isGlobal, indexed] = match,
          map = isGlobal ? global : local;
        arity(
          indexed
            ? action === "set"
              ? 3
              : 2
            : ["set", "add"].includes(action)
              ? 2
              : 1
        );
        const key = args[0],
          current = String(map.get(key) ?? "");
        if (!key.length || key.length > 512) fail("variable-key-limit");
        if (indexed) {
          const index = args[1];
          if (["__proto__", "prototype", "constructor"].includes(index))
            fail("unsafe-variable-index");
          if (
            /^-?\d+$/.test(index) &&
            (Number(index) < 0 || Number(index) > 1000)
          )
            fail("variable-index-limit");
          let object;
          try {
            object = JSON.parse(current || (/^\d+$/.test(index) ? "[]" : "{}"));
          } catch {
            fail("invalid-variable-container");
          }
          if (!object || typeof object !== "object")
            fail("invalid-variable-container");
          if (Array.isArray(object) && !/^\d+$/.test(index))
            fail("invalid-array-index");
          if (action === "get")
            return bounded(
              Object.hasOwn(object, index)
                ? typeof object[index] === "object"
                  ? JSON.stringify(object[index])
                  : object[index]
                : ""
            );
          if (action !== "set") fail("unsupported-variable-operation");
          Object.defineProperty(object, index, {
            value: args[2],
            enumerable: true,
            writable: true,
            configurable: true
          });
          write(map, key, JSON.stringify(object));
          return "";
        }
        if (action === "get") return bounded(current);
        if (action === "has") return String(map.has(key));
        if (action === "delete") {
          map.delete(key);
          return "";
        }
        let value = args[1];
        if (action === "inc" || action === "dec")
          value = action === "inc" ? "1" : "-1";
        if (action === "add" || action === "inc" || action === "dec") {
          let array;
          try {
            array = JSON.parse(current);
          } catch {
            array = undefined;
          }
          if (Array.isArray(array)) {
            if (array.length >= 1001) fail("variable-index-limit");
            array.push(
              action === "inc" || action === "dec" ? Number(value) : value
            );
            value = JSON.stringify(array);
          } else
            value =
              Number.isFinite(Number(current)) && Number.isFinite(Number(value))
                ? String(Number(current) + Number(value))
                : current + value;
        }
        write(map, key, value);
        return action === "inc" || action === "dec" ? value : "";
      }
      if (name === "else") fail("unexpected-else");
      if (name === "space" || name === "newline") {
        arity(0, 1);
        const count = Number(args[0] ?? 1);
        if (!Number.isInteger(count) || count < 0 || count > 60000)
          fail("repeat-limit");
        return (name === "space" ? " " : "\n").repeat(count);
      }
      if (name === "trim") {
        arity(1);
        return node.body ? args[0] : args[0].trim();
      }
      if (name === "reverse") {
        arity(1);
        return Array.from(args[0]).reverse().join("");
      }
      if (name === "random" || name === "pick") {
        let items = args;
        if (node.args.length === 1)
          items = args[0]
            .split(args[0].includes("::") ? "::" : /(?<!\\),/)
            .map((item) => item.trim().replace(/\\,/g, ","));
        if (!items.length) return "";
        let choice;
        if (name === "random") choice = random();
        else {
          let hash = 2166136261;
          for (const ch of `${env.seed ?? ""}\u0000${text}\u0000${node.offset}`) {
            hash ^= ch.charCodeAt(0);
            hash = Math.imul(hash, 16777619);
          }
          choice = (hash >>> 0) / 4294967296;
        }
        return items[Math.floor(choice * items.length)];
      }
      if (name === "roll") {
        arity(1);
        const formula = /^\d+$/.test(args[0]) ? `1d${args[0]}` : args[0],
          m = /^(\d+)d(\d+)(?:\s*([+-])\s*(\d+))?$/i.exec(formula);
        if (
          !m ||
          +m[1] < 1 ||
          +m[1] > 1000 ||
          +m[2] < 1 ||
          +m[2] > 1000000 ||
          +(m[4] ?? 0) > 1000000
        )
          fail("invalid-dice");
        let total = m[3] === "-" ? -Number(m[4]) : Number(m[4] ?? 0);
        for (let i = 0; i < +m[1]; i++) {
          tick();
          total += 1 + Math.floor(random() * +m[2]);
        }
        return String(total);
      }
      const date = new Date(env.now ?? Date.now());
      if (!Number.isFinite(date.getTime())) fail("invalid-date");
      if (name === "datetimeformat") {
        arity(1);
        return format(args[0], date);
      }
      if (name === "time") {
        arity(0, 1);
        if (args.length) {
          const offset = /^UTC([+-]\d{1,2})(?::([0-5]\d))?$/.exec(args[0]);
          if (!offset || Math.abs(+offset[1]) > 23) fail("invalid-time-offset");
          const minutes =
            +offset[1] * 60 +
            (offset[1].startsWith("-") ? -1 : 1) * Number(offset[2] ?? 0);
          return format("LT", new Date(date.getTime() + minutes * 60000), true);
        }
        return format("LT", date);
      }
      arity(0);
      const pattern = {
        date: "LL",
        weekday: "dddd",
        isodate: "YYYY-MM-DD",
        isotime: "HH:mm"
      }[name];
      if (!pattern) fail("unsupported-macro");
      return format(pattern, date);
    }
    return run(ast);
  }
  function split(text, max = 20000) {
    if (!Number.isInteger(max) || max < 1 || max > 60000) fail("chunk-limit");
    const ranges = parse(text)
      .filter((node) => typeof node !== "string")
      .map((node) => [node.offset, node.end]);
    if (ranges.some(([start, end]) => end - start > max))
      fail("macro-block-chunk-limit");
    const chunks = [];
    let start = 0;
    while (start < text.length) {
      let end = Math.min(start + max, text.length);
      const crossing = ranges.find(
        ([left, right]) => left < end && right > end
      );
      if (crossing) end = crossing[0];
      if (end <= start) fail("macro-block-chunk-limit");
      if (end < text.length) {
        const tail = text.slice(start, end),
          whitespace = Math.max(tail.lastIndexOf("\n"), tail.lastIndexOf(" "));
        const candidate = start + whitespace + 1;
        if (
          whitespace >= 0 &&
          !ranges.some(([left, right]) => left < candidate && right > candidate)
        )
          end = candidate;
      }
      if (
        end < text.length &&
        /[\uD800-\uDBFF]/.test(text[end - 1]) &&
        /[\uDC00-\uDFFF]/.test(text[end])
      )
        end--;
      if (end <= start) fail("chunk-limit");
      chunks.push(text.slice(start, end));
      start = end;
    }
    return chunks;
  }
  return { inspect, evaluate, split };
}
