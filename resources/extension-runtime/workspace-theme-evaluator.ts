import type { Expression, ThemePrograms, ThemeProgramValue } from "./workspace-theme-program.ts";

const collectionLimit = 1024;
const reserved = new Set(["__proto__", "prototype", "constructor"]);
const finite = (n: ThemeProgramValue): n is number => typeof n === "number" && Number.isFinite(n);
const usableKey = (key: ThemeProgramValue): key is string => typeof key === "string" && key.length <= 256 && !reserved.has(key);

/** Closed evaluator. Both work and temporary allocation draw from the same budget. */
export function evaluateThemeProgram(programs: ThemePrograms, name: string, inputs: ThemeProgramValue[], fuel = 240_000): ThemeProgramValue {
  const spend = (amount = 1) => { if ((fuel -= amount) < 0) throw new Error("主题规则运算超限"); };
  const list = (value: ThemeProgramValue) => {
    if (!Array.isArray(value) || value.length > collectionLimit) throw new Error("需要有限列表");
    return value;
  };
  const call = (target: string, values: ThemeProgramValue[], depth: number): ThemeProgramValue => {
    if (depth > 32 || !Object.hasOwn(programs, target)) throw new Error("主题规则调用超限");
    const program = programs[target]!;
    if (program.args.length !== values.length) throw new Error("主题规则参数数量不匹配");
    return run(program.body, new Map(program.args.map((key, index) => [key, values[index]!])), depth);
  };
  function run(value: Expression, scope: ReadonlyMap<string, ThemeProgramValue>, depth: number): ThemeProgramValue {
    spend();
    if (!Array.isArray(value)) return value;
    const [op, ...args] = value;
    const ev = (index: number) => run(args[index]!, scope, depth);
    const child = (index: number, bindings: [string, ThemeProgramValue][]) =>
      run(args[index]!, new Map([...scope, ...bindings]), depth);
    const numeric = (index: number) => {
      const n = ev(index);
      if (!finite(n)) throw new Error("需要有限数值");
      return n;
    };
    const result = (() => {
      switch (op) {
        case "var": return scope.get(args[0] as string) ?? null;
        case "get": {
          const data = ev(0), key = ev(1);
          if (Array.isArray(data)) return typeof key === "number" && Number.isInteger(key) && key >= 0 ? data[key] ?? null : null;
          return data && typeof data === "object" && usableKey(key) && Object.hasOwn(data, key) ? data[key] ?? null : null;
        }
        case "list": return args.map((_, i) => ev(i));
        case "object": return {};
        case "let": return child(2, [[args[0] as string, ev(1)]]);
        case "call": return call(args[0] as string, args.slice(1).map((_, i) => ev(i + 1)), depth + 1);
        case "if": return ev(0) ? ev(1) : ev(2);
        case "and": return args.every((_, i) => Boolean(ev(i)));
        case "or": return args.some((_, i) => Boolean(ev(i)));
        case "not": return !ev(0);
        case "eq": return ev(0) === ev(1);
        case "lt": return numeric(0) < numeric(1);
        case "lte": return numeric(0) <= numeric(1);
        case "add": return numeric(0) + numeric(1);
        case "sub": return numeric(0) - numeric(1);
        case "mul": return numeric(0) * numeric(1);
        case "div": return numeric(0) / numeric(1);
        case "mod": return numeric(0) % numeric(1);
        case "min": return Math.min(numeric(0), numeric(1));
        case "max": return Math.max(numeric(0), numeric(1));
        case "floor": return Math.floor(numeric(0));
        case "round": return Math.round(numeric(0));
        case "ceil": return Math.ceil(numeric(0));
        case "number": return finite(ev(0));
        case "record": {
          const data = ev(0);
          return Boolean(data && typeof data === "object" && !Array.isArray(data));
        }
        case "length": return list(ev(0)).length;
        case "range": {
          const start = args.length === 1 ? 0 : numeric(0);
          const n = numeric(args.length - 1);
          if (n < 0 || n > collectionLimit || !Number.isInteger(n)) throw new Error("列表长度超限");
          spend(n);
          return Array.from({ length: n }, (_, i) => start + i);
        }
        case "map": case "some": case "find": {
          const values = list(ev(0)), check = (item: ThemeProgramValue) => child(2, [[args[1] as string, item]]);
          spend(values.length);
          if (op === "map") return values.map(check);
          if (op === "some") return values.some(check);
          return values.find(check) ?? null;
        }
        case "reduce": {
          const values = list(ev(0)), initial = ev(1);
          spend(values.length);
          return values.reduce((total, item) => child(4, [[args[2] as string, total], [args[3] as string, item]]), initial);
        }
        case "append": {
          const values = list(ev(0));
          if (values.length >= collectionLimit) throw new Error("列表长度超限");
          spend(values.length);
          return [...values, ev(1)];
        }
        case "set": {
          const data = ev(0), key = ev(1), next = ev(2);
          if (Array.isArray(data)) {
            if (!Number.isInteger(key) || typeof key !== "number" || key < 0 || key >= data.length) throw new Error("列表下标无效");
            spend(data.length);
            const copy = data.slice(); copy[key] = next; return copy;
          }
          if (data && typeof data === "object" && usableKey(key)) {
            const count = Object.keys(data).length;
            if (count >= collectionLimit && !Object.hasOwn(data, key)) throw new Error("记录长度超限");
            spend(count);
            return { ...data, [key]: next };
          }
          throw new Error("记录键无效");
        }
      }
    })();
    if (typeof result === "number" && (!Number.isFinite(result) || Math.abs(result) > 1e12)) throw new Error("主题规则产生无效数值");
    return result;
  }
  const result = call(name, inputs, 0);
  // Count repeated references too: a small expression can build a value whose
  // JSON representation is exponentially larger than its in-memory graph.
  const pending: [ThemeProgramValue, number][] = [[result, 0]];
  let outputBudget = 8192;
  while (pending.length) {
    const [value, depth] = pending.pop()!;
    if (--outputBudget < 0 || depth > 12) throw new Error("主题规则结果超限");
    if (value && typeof value === "object") {
      for (const child of Object.values(value)) pending.push([child, depth + 1]);
    }
  }
  return result;
}
