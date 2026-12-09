import type { ControlDatabase } from "../control-plane/database.ts";
import type { TaskFile } from "./task-files.ts";

type Direction = "input" | "output";
type FileSlot = { index: number; name: string; size: number };

/** One payload directory and one quota charge for each run's input or output. */
export class BotRunFiles {
  private readonly db: ControlDatabase;
  constructor(db: ControlDatabase) { this.db = db; }

  save(run: string, direction: Direction, files: readonly TaskFile[], projectId?: string) {
    if (!files.length) return;
    const storage = this.db.botFiles.write(direction, files.map(({ content }, index) => ({ name: String(index), content })), projectId);
    const bytes = files.reduce((total, file) => total + file.content.byteLength, 0);
    const inputs = direction === "input" ? JSON.stringify(files.map((file, index): FileSlot =>
      ({ index, name: file.name, size: file.content.byteLength }))) : null;
    this.db.sql.prepare("INSERT INTO bot_run_file_groups VALUES(?,?,?,?,?)").run(run, direction, storage, bytes, inputs);
  }

  inputs(run: string): TaskFile[] {
    const group = this.db.sql.prepare("SELECT storage_key,input_files FROM bot_run_file_groups WHERE run_id=? AND direction='input'").get(run);
    if (!group) return [];
    return (JSON.parse(String(group.input_files)) as FileSlot[]).map(({ name, index, size }) => ({
      name, content: this.db.botFiles.read(String(group.storage_key), String(index), size),
    }));
  }

  discard(run: string, direction: Direction) {
    this.db.sql.prepare("DELETE FROM bot_run_file_groups WHERE run_id=? AND direction=?").run(run, direction);
  }
}
