# Run a Python or native command from an app

**English** · [简体中文](README.zh-CN.md)

This sample is for a **one-shot command**. For a persistent server use the [HTTP process example](../http-process-app/README.md). Here the UI's business route and MCP tools share parameter validation and the managed command implementation in `business.mjs`. The optional Node adapter belongs to this package, not to every Pinory extension.

Copy the directory outside the repository, then build:

```sh
npm install
npm run build
```

The default Python backend uses the standard library. For additional Python packages declare hash-locked requirements under `environment.dependencies.lockFiles`; let the host select the interpreter and private environment. For a native version run `node build.mjs --native` on the developer machine. `PINORY_GO` can select Go; `GOOS` and `GOARCH` select a cross-compile target. Include the resulting binary before setting `backend` to `native`. Users do not need a compiler.

Package the result with `node scripts/package-app.mjs <package-directory> <new-output-directory>`, or build an equivalent independent artifact. Only for [offline delivery](../../marketplace-offline-dependencies.md), add `--with-dependencies --target=linux-x64` with the recipient's actual platform and architecture. This collects locked archives, not interpreters or native executables. `app.json.files` includes the business assets. Install in the desired supported layer. The app always saves project calculations in its allocated private `calculations.json`. Shared locks and atomic replacement protect updates across workers. History and tasks are capped at 100 each and pending tasks at 20.

Try a foreground calculation, then enable background operation and authorize command execution before scheduling one five seconds later. Close the page and reopen it to inspect the result. The scheduler waits without a page timer or MCP heartbeat. Missing permission pauses the job; disabling the background service does not erase the business record. Stable IDs avoid duplicate calculation on safe retry. See [runtime environments](../../runtime-environments.md).
