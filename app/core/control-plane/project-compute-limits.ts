import type { ControlDatabase } from "./database.ts";
import {
  normalizeProjectResourceBudget,
  type ProjectResourceBudget,
} from "../security/sandbox/project-resource-budget.ts";

const caches = new WeakMap<ControlDatabase, Map<string, ProjectResourceBudget>>();

function limits(db: ControlDatabase) {
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    for (const row of db.sql.prepare(`SELECT p.path_key,l.cpu_cores,l.memory_bytes
      FROM project_compute_limits l JOIN projects p ON p.id=l.project_id`).all()) {
      cache.set(String(row.path_key), normalizeProjectResourceBudget({
        cpuCores: row.cpu_cores === null ? undefined : Number(row.cpu_cores),
        memoryBytes: row.memory_bytes === null ? undefined : Number(row.memory_bytes),
      }));
    }
    caches.set(db, cache);
  }
  return cache;
}

export function projectComputeLimit(db: ControlDatabase, pathKey: string) {
  return limits(db).get(pathKey);
}

export function setProjectComputeLimit(
  db: ControlDatabase, project: { id: string; pathKey: string }, input: ProjectResourceBudget,
) {
  const budget = normalizeProjectResourceBudget(input);
  const cache = limits(db);
  if (budget.cpuCores === undefined && budget.memoryBytes === undefined) {
    db.sql.prepare("DELETE FROM project_compute_limits WHERE project_id=?").run(project.id);
    cache.delete(project.pathKey);
  } else {
    db.sql.prepare(`INSERT INTO project_compute_limits VALUES(?,?,?)
      ON CONFLICT(project_id) DO UPDATE SET cpu_cores=excluded.cpu_cores, memory_bytes=excluded.memory_bytes
      WHERE cpu_cores IS NOT excluded.cpu_cores OR memory_bytes IS NOT excluded.memory_bytes`)
      .run(project.id, budget.cpuCores ?? null, budget.memoryBytes ?? null);
    cache.set(project.pathKey, budget);
  }
}

export function forgetProjectComputeLimit(db: ControlDatabase, pathKey: string) {
  caches.get(db)?.delete(pathKey);
}
