# Conversations, branches and history

**English** · [简体中文](sessions.zh-CN.md)

A conversation belongs to a project, Agent and session ID. Open it from the active Agent's session list. Starting, renaming or switching a conversation does not create another Agent or copy project files. Switching a view changes subscriptions; accepted work stays attached to its original session.

Use a new conversation for a clean history. Fork to continue along a separate branch. Editing from an earlier point changes which history the new continuation follows; inspect the branch before sending. Summarizing reduces the context needed by subsequent model calls. It is not equivalent to deleting the user's transcript. Use export when you need a separate readable copy.

If summarization interrupts an ongoing turn, the Agent also receives the user's request and any steering text that would otherwise fall outside the retained history. These come from the current branch, separately from the generated summary. Reopening the session restores them in the same position; later messages do not move or repeat them. If recovery must summarize the entire context and the request itself is too long, the Agent receives its beginning and end with the omission marked. The full request remains in the transcript.

The interface loads history in pages and fetches the branch tree only when you open the branch panel. For long conversations, Core builds a local SQLite index on demand, then reads the requested messages and the context needed to display them. The Pi JSONL remains the source of truth; deleting a conversation also removes its index. If a disconnection outlasts the event replay window, the interface reloads the conversation instead of skipping missed events.

An incomplete stream, a cancelled response and a completed tool call are different events; do not resubmit a user action purely because a view reconnected. Attachments and tool results may be referenced from session records. Deleting history or an attachment can affect how an old result displays; check which object the confirmation names.

To show a screenshot in a reply, save it in the project and embed it, for example `![Screenshot](<reports/home page.png>)`. A path in backticks stays in the text and does not load an image. Clicking a raster image path uses its selected App, or the chat image viewer if no default App is available. The file must still exist and be readable. Local mode can open permitted files outside the project. In an isolated project, write deliverables inside the project and link to a relative path or `/workspace/...`. Mentioning a host or container-only file does not import it.

For backend integration, use `sessions.list` for paged metadata and `sessions.read` with the returned byte offset for text; don't fabricate a path from the session's display name. See [Host API](extension-backends.md), [chat events](chat-flow.md) and [agents](agents.md).

The host session API renames and deletes by session ID in the bound project and Agent. A missing session returns HTTP 404. Delete requests need no body.

You can import up to 8 MiB of native Pi JSONL into the selected project. Invalid conversation data returns a validation message. If the host cannot store an import, it returns a server error and records the details in its log. HTML and JSONL exports stream to the browser.
