import { join } from "node:path";
import { openControlPlane } from "../../app/core/control-plane/index.ts";
import type { UiProject } from "../../app/core/types.ts";

export function provisionProjects(home: string, projects: UiProject[]): void {
  const plane = openControlPlane(join(home, ".pi", "pinory", "control.sqlite"));
  try {
    plane.database.transaction(() => {
      for (const project of [...projects].reverse()) plane.projects.create(project);
      plane.database.sql.exec("INSERT INTO metadata VALUES ('projects_initialized','1')");
    });
  } finally { plane.database.close(); }
}
