import { join } from "node:path";
import { hostStateDir } from "../paths.ts";
import { ControlDatabase } from "./database.ts";
import { SqliteProjectRepository } from "./projects.ts";
import { SqlitePolicyRepository } from "./policies.ts";
import { SqliteShareRepository } from "./shares.ts";
import { LocalIdentityService } from "./identity.ts";
import { SqliteAgentRepository } from "./agents.ts";
import { closeWorkspacePresentation } from "./workspace-presentation.ts";

export function openControlPlane(file: string) {
  const database = new ControlDatabase(file), projects = new SqliteProjectRepository(database);
  return { database, projects, agents: new SqliteAgentRepository(database), policies: new SqlitePolicyRepository(database), shares: new SqliteShareRepository(database, projects),
    identity: new LocalIdentityService(database) };
}

let plane: ReturnType<typeof openControlPlane> | undefined;
export const controlDatabaseFile = join(hostStateDir, "control.sqlite");
export function controlPlane() { return plane ??= openControlPlane(controlDatabaseFile); }
export function closeControlPlane(): void {
  closeWorkspacePresentation();
  plane?.database.close();
  plane = undefined;
}
