/** Async project reads may publish only within the project lifetime that started them. */
export class ProjectRequests {
  private generation = 0;
  private disposed = false;
  private sequences = new Map<string, number>();

  private projectId: string;
  constructor(projectId: string) { this.projectId = projectId; }

  setProject = (projectId: string) => {
    if (this.projectId === projectId) return;
    this.projectId = projectId;
    this.generation++;
    this.sequences.clear();
  };

  begin(name: string) {
    const id = this.projectId, epoch = this.generation;
    const sequence = (this.sequences.get(name) ?? 0) + 1;
    this.sequences.set(name, sequence);
    return { projectId: id, current: () => !this.disposed && id === this.projectId
      && epoch === this.generation && this.sequences.get(name) === sequence };
  }

  dispose = () => { this.disposed = true; this.generation++; this.sequences.clear(); };
}
