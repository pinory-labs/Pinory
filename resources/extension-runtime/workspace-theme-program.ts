import { z } from "zod";

// The grammar is shared by the archive validator, the browser and the store.
// Values and calls are data. No instruction resolves a JavaScript property or function.
const arity = {
  var: [1, 1], get: [2, 2], list: [0, 16], object: [0, 0], let: [3, 3], call: [1, 9],
  if: [3, 3], and: [2, 12], or: [2, 12], not: [1, 1], eq: [2, 2],
  lt: [2, 2], lte: [2, 2], add: [2, 2], sub: [2, 2], mul: [2, 2], div: [2, 2],
  mod: [2, 2], min: [2, 2], max: [2, 2], floor: [1, 1], round: [1, 1], ceil: [1, 1],
  length: [1, 1], range: [1, 2], map: [3, 3], some: [3, 3], find: [3, 3], reduce: [5, 5],
  append: [2, 2], set: [3, 3], number: [1, 1], record: [1, 1],
} as const;
type Operation = keyof typeof arity;
export type Expression = null | boolean | number | string | [Operation, ...Expression[]];
export type ThemeProgramValue = null | boolean | number | string | ThemeProgramValue[] | { [key: string]: ThemeProgramValue };
export const themeProgramName = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
  .refine(name => name !== "constructor" && name !== "prototype", "保留的名称");
const operation = z.enum(Object.keys(arity) as [Operation, ...Operation[]]);
const expression: z.ZodType<Expression> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number().min(-1e9).max(1e9), z.string().max(256).regex(/^[^\p{Cc}\p{Cf}]*$/u),
  z.tuple([operation], expression).refine(([op, ...args]) => {
    const [min, max] = arity[op];
    return args.length >= min && args.length <= max;
  }, "表达式的操作数数量不正确"),
]));
export const themeProgramsSchema = z.record(themeProgramName, z.strictObject({
  args: z.array(themeProgramName).max(8),
  body: expression,
}));
export type ThemePrograms = z.infer<typeof themeProgramsSchema>;

export function checkThemeProgramBudget(value: unknown) {
  if (!value || typeof value !== "object") return;
  const initial = Object.values(value);
  if (initial.length > 32) throw new Error("主题规则数量超限");
  const stack: [unknown, number][] = initial.map(value => [value, 0]);
  let count = 0;
  while (stack.length) {
    const [item, depth] = stack.pop()!;
    if (++count > 2600 || depth > 24) throw new Error("主题规则大小或深度超限");
    if (item && typeof item === "object") for (const child of Object.values(item)) stack.push([child, depth + 1]);
  }
}

export function checkThemePrograms(programs: ThemePrograms, issue: (at: string, reason: string) => void) {
  const dependencies = new Map<string, Set<string>>();
  for (const [name, program] of Object.entries(programs)) {
    const called = new Set<string>();
    dependencies.set(name, called);
    if (new Set(program.args).size !== program.args.length) issue(name, "规则参数不能重复");
    function visit(value: Expression, scope: ReadonlySet<string>) {
      if (!Array.isArray(value)) return;
      const [op, ...args] = value;
      const bind = (v: Expression | undefined): string => {
        if (typeof v === "string" && themeProgramName.safeParse(v).success) return v;
        issue(name, "绑定名称无效");
        return "";
      };
      const inspect = (v: Expression | undefined, locals = scope) => { if (v !== undefined) visit(v, locals); };
      switch (op) {
        case "var":
          if (typeof args[0] !== "string" || !scope.has(args[0])) issue(name, "规则只能读取已定义的参数和局部变量");
          return;
        case "call": {
          const target = bind(args[0]);
          if (!Object.hasOwn(programs, target) || programs[target]!.args.length !== args.length - 1)
            issue(name, "引用的规则不存在或参数数量不匹配");
          called.add(target);
          args.slice(1).forEach(arg => inspect(arg));
          return;
        }
        case "let":
          inspect(args[1]);
          inspect(args[2], new Set([...scope, bind(args[0])]));
          return;
        case "map": case "some": case "find":
          inspect(args[0]);
          inspect(args[2], new Set([...scope, bind(args[1])]));
          return;
        case "reduce": {
          inspect(args[0]); inspect(args[1]);
          const bindings = [bind(args[2]), bind(args[3])];
          if (bindings[0] === bindings[1]) issue(name, "集合和累计值需要不同的名称");
          inspect(args[4], new Set([...scope, ...bindings]));
          return;
        }
        default: args.forEach(arg => inspect(arg));
      }
    }
    visit(program.body, new Set(program.args));
  }
  const done = new Set<string>(), active = new Set<string>();
  const visit = (name: string) => {
    if (done.has(name)) return;
    if (active.has(name)) { issue(name, "主题规则不能递归调用"); return; }
    active.add(name);
    for (const child of dependencies.get(name) ?? []) visit(child);
    active.delete(name); done.add(name);
  };
  for (const name of dependencies.keys()) visit(name);
}
