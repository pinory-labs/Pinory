# Sending a message and following its progress

**English** · [简体中文](chat-flow.zh-CN.md)

Choose a project, Agent and session before sending. Text, selected skills, references and attachments are inputs to that turn. Uploads need to finish before their files can be used. Opening an app alone does not submit a message or invoke a model.

Pinory streams model and tool events into the original conversation. A tool call being generated is not yet running. A stop, a retry, an outstanding approval and a final reply are different states. Check the activity or approval detail if a turn appears to wait. Use steering to guide ongoing work or queue a follow-up according to the selected mode. Do not duplicate a side-effecting request just because the network disconnected.

The first fragment of each reasoning or answer block appears immediately. When fragments arrive rapidly, the chat view combines adjacent updates to the same block and shows the remaining text before moving on to a tool or another block. It never simulates typing. Reconnecting in the same view resumes from the last received event. Returning to a conversation requests the current partial reply again, without resending the prompt.

An app and its chat panel use the same conversation state. Switching visible apps can preserve their live views and drafts. A result initiated from session A must still belong to A after a switch to B. For external app work, capture the origin before submitting the job.

The transcript groups related tool and reasoning activity while preserving the final reply. Large conversations render recent complete turns first; request earlier history to expand the view. The UI's display window is different from the model input budget and from the on-disk history. See [sessions](sessions.md), [model configuration](model-configuration.md) and [prompt caching](prompt-caching.md).
