# Prepare and verify an isolated project

**English** · [简体中文](sandbox-adapters.zh-CN.md)

Choose project isolation or full native access under **Settings → Permissions**. Save the choice. Use the runner setup and test action to verify the actual environment. Finding a binary on `PATH` does not prove the policy can enforce a restricted filesystem or process view.

On personal local installations, the first project uses full native access; later projects default to isolation only after the isolation environment passes its check. See [projects](projects.md).

| Host | Native mode | Strict project isolation |
| --- | --- | --- |
| Windows | Managed native process and Job Object | Docker Engine in the configured WSL 2 distribution; Docker Desktop is not required |
| Linux | Managed native process | Docker or Podman project container |
| macOS | Managed native process | Docker or Podman project container |

The execution runner checks authorization and prepares paths and environment. The sandbox adapter starts and cleans up the process. A trusted supervisor inside the project container creates the task-specific view. Changing an app permission may replace its worker without rebuilding the whole project container. A project container is not automatically a private boundary between all tasks inside it.

On Windows, Pinory uses the distribution's existing Docker service. Isolated projects can trigger background WSL and daemon warmup after the web listener starts; this does not create project tasks or fetch packages on every page load. Project files on a Windows drive remain the original files. Docker sees translated WSL paths for mount sources, while workers see Linux paths such as `/workspace`.

Verify startup, visible project files, private extension data, read-only shares and cleanup under the actual identity. Unavailable isolation must stop the action rather than falling back to native execution. See [permissions](security.md), [Docker deployment](docker.md) and [project paths](project-paths.md).
