# Pinory

**English** · [简体中文](README.zh-CN.md)

**Pinory is an open-source, self-hosted AI operating system.** Describe an app in chat, then open it in the same project as soon as it's built. There's no separate server to deploy it to.

[One-command install](#one-command-install) · [Download](https://github.com/pinory-labs/Pinory/releases/latest) · [Docker](docs/public/docker.md) · [Build an app](docs/public/apps.md) · [Handbook](docs/public/README.md) · [MIT license](LICENSE)

## Build an app in chat and use it right away

> Build me a quoting app. Let me enter an item, unit price and quantity. Calculate the total and save each quote.

Once the app is installed and enabled in your project, open it from the app bar and try a real quote. Missing a discount field? Go back to chat and ask, “Add a discount field and show both the original and discounted prices.” Next time, open the app directly. No need to find the conversation or ask a model to do the math again.

**Already have a quoting script?** Try asking, “Keep my existing Python pricing logic, build a Vue form around it and make the calculation available to the agent.”

<p align="center">
  <a href=".github/images/desktop-en.webp"><img src=".github/images/desktop-en.webp" width="76%" alt="Starbreaker running in a Pinory desktop window with the project panel on the left and the taskbar below"></a>
  <a href=".github/images/webapp-en.webp"><img src=".github/images/webapp-en.webp" width="22%" alt="Starbreaker in the mobile web app with a portrait playfield, touch controls and bottom navigation"></a>
</p>

*The same [Starbreaker app](resources/apps/pinory-starbreaker/) runs in a [Pinory desktop](docs/public/workspace-themes.md) window on the left and in the mobile web app on the right. On a phone, drag to move the paddle.*

## You and your agents use the same apps

**Each project is a working environment of its own.** Install apps, manage files, schedule background jobs and choose which tools each agent can use. Start in an app, hand a step to an agent and pick up where it left off.

![Pinory with Tasks and chat side by side: the agent reads a release checklist on the right and adds Update the installation guide to the list on the left](.github/images/release-tasks-en.webp)

Here, the agent read `release-checklist.md` and added the remaining item, “Update the installation guide,” to Tasks. Close the conversation and the to-do is still there. You can edit it, schedule it or check it off in the app.

The built-in [file manager](resources/apps/pinory-files/), [Tasks](resources/apps/pinory-tasks/) and [browser](resources/apps/pinory-browser/) are apps themselves. You can read their source, build an alternative and install it in one project without rebuilding Pinory.

## Build apps in the languages you know

Choose your frontend and backend independently. For example, write the UI in TypeScript and React while keeping your data processing in Python. You don't have to port your business logic to JavaScript.

- **[Frontend](docs/public/apps.md):** Use plain HTML, CSS and JavaScript or a framework like React or Vue. Each app ships its own dependencies, independent of Pinory's internal React version.
- **[Backend](docs/public/extension-backends.md):** Use a Node.js module or run a separate HTTP service in Python, C#/.NET or another language. Compiled programs written in Go or Rust can implement the same HTTP interface.
- **[Runtime](docs/public/runtime-environments.md):** Declare the runtime and version your app needs in its manifest. For precompiled programs, ship a binary for each target operating system and architecture.

### One backend, two ways to use it

In the quoting app, tapping **Calculate** on a phone and asking an agent for a quote both hit the same endpoint. The [sample app](docs/public/examples/http-process-app/README.md) includes two backend implementations: [Python](docs/public/examples/http-process-app/backend.py) and [Go](docs/public/examples/http-process-app/backend.go).

```text
Web form ── HTTP ──────────────────┐
                                   ├── POST /calculate ── your backend
Agent    ── MCP ── Pinory adapter ──┘
```

The [form](docs/public/examples/http-process-app/client.ts) calls the API directly. Declare the `calculate` tool, its input schema and its route in the [app manifest](docs/public/examples/http-process-app/app.json). Pinory forwards tool calls to the same backend, so you don't need to write an MCP server. When the pricing rule changes, you edit it in one place.

An app can also let an agent work **in the UI you're using**. In the [Notes example](docs/public/examples/notes-app/README.md), ask the agent to shorten a draft. The edit appears in your text box, ready for review. If you kept typing, the app rejects the stale edit. You decide what to save. Ordinary editing and saving don't call a model.

## What the host handles

| You need | How it works in Pinory |
| --- | --- |
| Run the same app on different datasets | Install once and enable it per [project](docs/public/projects.md). Each project has its own files, settings and app data. [Share an original file](docs/public/collaboration.md) with read or edit access when needed. |
| Run a job after you close the tab | A [scheduled plugin](docs/public/examples/scheduled-plugin/README.md) returns its next run time. The host wakes it up. The plugin needs neither a worker between runs nor a model. |
| Run projects in separate environments | Each [isolated project](docs/public/sandbox-adapters.md) gets its own Docker container. Apps and agents in that project share it, so you don't have to deploy a container per tool. |
| Step into an automated workflow | Watch the [browser](docs/public/browser.md), take over when a site needs your input and return control in the same session. |

## Run Pinory

### One-command install

With [GitHub CLI](https://cli.github.com/) (`gh`), install the latest release into a new `Pinory` folder in the current directory. Node is included. For a private repository, first run `gh auth login` with an account that has access. Already installed? Follow the [update guide](docs/public/releasing.md#update) instead.

**Windows x64 · Command Prompt (`cmd.exe`)**

```bat
mkdir Pinory && gh release download -R pinory-labs/Pinory -p "*-windows-x64.zip" -O Pinory.zip && tar -xf Pinory.zip -C Pinory --strip-components=1
```

Open `Pinory\Pinory.exe` to start. You can delete `Pinory.zip` after extraction.

**Linux x64 · Terminal**

```sh
mkdir Pinory && gh release download -R pinory-labs/Pinory -p '*-linux-x64.tar.gz' -O - | tar -xz -C Pinory --strip-components=1 && ./Pinory/install.sh
```

On **macOS**, replace `linux-x64` with `macos-arm64` for Apple silicon or `macos-x64` for Intel. Run `pinory start` (or `~/.local/bin/pinory start` if the command isn't on your PATH).

### Manual download or Docker

No `gh`? [Download a release](https://github.com/pinory-labs/Pinory/releases/latest) for Windows, macOS, Linux or Docker. See [installation and updates](docs/public/releasing.md) for checksum verification and platform instructions.

Or build from a checkout with Docker Compose, from the repository root:

```sh
docker compose up --build
```

Open `http://127.0.0.1:30143` and create the local owner account. No Pinory cloud account is required. For remote or proxied setup, the one-time code is in `userdata/.pi/pinory/owner-setup-code` (`docker-data/userdata/.pi/pinory/owner-setup-code` with this repository's [Compose file](docker-compose.yml)).

Try the [scheduled plugin](docs/public/examples/scheduled-plugin/README.md) without installing dependencies or configuring a model. To use an agent, [connect a model](docs/public/model-configuration.md) in Settings. A remote provider receives the content sent for inference.

### Which files can apps and agents access?

- **Full local access** is the default for your first local project. Choosing a folder called `Work` doesn't confine apps or agent commands to it. They may also read or change files outside `Work`, depending on the permissions of the account running Pinory.
- **Project isolation** limits access to project data and files you explicitly share. Choose it when you want to keep files from other projects out of reach.

Subsequent local projects default to isolation when the [isolation environment](docs/public/projects.md) is ready. Otherwise they default to full local access. Running Pinory itself in Docker doesn't automatically isolate projects.

## Developer resources

- [Core](app/core/) manages projects, permissions and process lifetimes. [Pi](docs/public/pi-runtime.md) runs agent sessions.
- [Bundled apps](resources/apps/) and [plugins](resources/extensions/) show how the [extension API](docs/public/extension-contract.md) is used in practice.
- [App development](docs/public/apps.md) · [Backend integration](docs/public/extension-backends.md) · [Host API schema](docs/public/schemas/host-api-v1.openapi.json) · [Operator CLI](docs/public/cli.md)
