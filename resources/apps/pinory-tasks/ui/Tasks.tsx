import { language, text } from "./language";
import {
action,
compareStructural,
observable,
reaction,
toJS
} from "mobx";
import { Observer } from "mobx-react-lite";
import {
createAppClient,
type AppHostContext,
} from "../../../extension-runtime/app-client";
import {
afterAppLayout,
appClasses,
useAppController,
} from "../../../extension-runtime/react-controller";
import { createTaskManager } from "./task-manager";
import TaskConditionsEditor from "./TaskConditionsEditor";
import { BotTaskTargetFields } from "./BotTaskTargetFields";
import { createTaskTargets } from "./task-targets";

type Props = {} & {};
export default function Tasks(input: Props) {
  const controller = useAppController(createTasksController, {
    ...{},
    ...input,
  });

  return controller && <Observer>{controller.render}</Observer>;
}
function createTasksController(_props: Props) {
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable({ dark: false, active: false }, {});
  const derived = observable({
    get dirty() {
      return manager.hasUnsavedChanges;
    },
  });
  let hostContext: AppHostContext | undefined;
  const client = createAppClient({
    name: "pinory-tasks",
    init: action((context, theme) => {
      hostContext = context;
      language.setHostLocale(context.locale);
      ui.dark = theme === "dark";
      ui.active = context.active;
      void refresh();
    }),
    changed: action((context, theme) => {
      hostContext = context;
      language.setHostLocale(context.locale);
      ui.dark = theme === "dark";
      const becameVisible = !ui.active && context.active;
      ui.active = context.active;
      if (becameVisible) void refresh(true);
    }),
    resourcesChanged() {
      void refreshProject(true);
    },
  });
  const targets = createTaskTargets(body => client.scheduleDelivery(body,
    body.action === "list" ? { timeout: 15_000, maxTotalTimeout: 15_000 } : undefined));
  const refreshProject = (silent: boolean) => manager.isLoadingPlan ? Promise.resolve() : manager.loadTasksConfig({ silent });
  const refresh = async (silent = false) => {
    await Promise.all([refreshProject(silent), targets.refresh()]);
  };
  const manager = createTaskManager({
    panelVisible: () => ui.active,
    account: targets,
    callApi: async <T,>(body: Record<string, unknown>): Promise<T> => {
      const draft = body.draft as
        | {
            mode?: string;
            delivery?: string;
            executionMode?: string;
          }
        | undefined;
      if (
        draft?.mode === "agent" &&
        draft.delivery === "current-session" &&
        draft.executionMode !== "loop"
      ) {
        if (!hostContext?.sessionId)
          throw new Error(text("chooseConversationBeforeSave"));
        body = {
          ...body,
          sessionTarget: {
            sessionId: hostContext.sessionId,
            createSession: hostContext.sessionPending === true,
          },
        };
      }
      return client.request<T>("tasks", body);
    },
  });
  client.setTools([
    {
      name: "select_task",
      description: "Select a task or scheduler panel in this view",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
      async execute(args) {
        if (
          typeof args.id !== "string" ||
          !manager.hasTask(args.id)
        )
          throw new Error("Task unavailable");
        if (args.id === "heartbeat") manager.selectedPlanTaskId = args.id;
        else {
          manager.selectedPlanTaskId = "custom";
          await afterAppLayout();
          const node = document.querySelector(
            '[data-task-id="' + CSS.escape(args.id) + '"]',
          );
          if (!node) throw new Error("Task row unavailable");
          node.scrollIntoView({ block: "nearest" });
          node.classList.add("agent-selected");
        }
        return { status: "applied", id: args.id };
      },
    },
    {
      name: "read_view_context",
      description: "Read selected task and unsaved form state",
      inputSchema: { type: "object" },
      execute() {
        return {
          selectedTask: manager.selectedPlanTaskId,
          dirty: manager.hasUnsavedChanges,
          draft: manager.taskDraft?.botTarget ? null : manager.taskDraft,
        };
      },
    },
    {
      name: "refresh",
      description: "Read current task data without discarding unsaved forms",
      inputSchema: { type: "object" },
      async execute() {
        await refresh(true);
        return { status: "applied" };
      },
    },
  ]);
  disposers.push(
    reaction(
      () => toJS([manager.selectedPlanTaskId, manager.taskDraft?.botTarget ? null : manager.taskDraft]),
      () => {
        void client.updateContext({
          selectedTask: manager.selectedPlanTaskId,
          draft: manager.taskDraft?.botTarget ? null : manager.taskDraft,
        });
      },
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => derived.dirty,
      (value) => {
        void client.dirty(value).catch(() => {});
      },
      { equals: compareStructural },
    ),
  );

  disposers.push(() => client.dispose());
  disposers.push(() => manager.dispose());

  return {
    api: {},
    mount() {
      for (const start of mounts) start();
    },
    dispose() {
      for (const stop of disposers.splice(0).reverse()) stop();
    },
    render: () => (
      <>
        <main className={appClasses("task-app", { dark: ui.dark })}>
          <header className={appClasses("task-toolbar")}>
            <strong>{text("tasks")}</strong>
            <span className={appClasses("task-toolbar-actions")}>
              {manager.isUserTaskPanel && <button type="button" className={appClasses("primary")}
                disabled={!manager.canCreateTask || Boolean(manager.taskDraft) || !!manager.taskMutationId}
                onClick={manager.newTask}>{text("newTask")}</button>}
              {manager.planSaveStatus ? (
                <span role="status">{manager.planSaveStatus}</span>
              ) : null}
              <button
                type="button"
                disabled={
                  manager.isSavingPlan ||
                  !!manager.taskMutationId
                }
                onClick={() => {
                  (() => {
                    void refresh(true);
                  })();
                }}
              >
                {text("refresh")}
              </button>
              {!manager.isUserTaskPanel ? (
                <button
                  type="button"
                  disabled={manager.isSavingPlan || !manager.tasksConfig}
                  className={appClasses("primary")}
                  onClick={() => {
                    (() => {
                      void manager.saveTasksConfig();
                    })();
                  }}
                >
                  {manager.isSavingPlan ? text("saving") : text("saveSettings")}
                </button>
              ) : null}
            </span>
          </header>
          {manager.planError ? (
            <p role="alert" className={appClasses("task-error")}>
              {manager.planError}
            </p>
          ) : null}
          <div className={appClasses("task-layout")}>
            <aside className={appClasses("manager-list task-manager-list")}>
              <div className={appClasses("task-nav-main")}>
                <button
                  type="button"
                  className={appClasses("manager-list-item", {
                    active: manager.selectedPlanTaskId === "custom",
                  })}
                  onClick={() => {
                    (() => {
                      manager.selectedPlanTaskId = "custom";
                    })();
                  }}
                >
                  <strong>{text("todos")}</strong>
                  <span>
                    {text("taskCount", { count: manager.openUserTasks.length })}
                  </span>
                </button>
                <button
                  type="button"
                  className={appClasses("manager-list-item task-filter-item", {
                    active: manager.selectedPlanTaskId === "open",
                  })}
                  onClick={() => {
                    (() => {
                      manager.selectedPlanTaskId = "open";
                    })();
                  }}
                >
                  <strong>{text("openTasks")}</strong>
                  <span>
                    {text("taskCount", { count: manager.openTaskItems.length })}
                  </span>
                </button>
                <button
                  type="button"
                  className={appClasses("manager-list-item task-filter-item", {
                    active: manager.selectedPlanTaskId === "recurring",
                  })}
                  onClick={() => {
                    (() => {
                      manager.selectedPlanTaskId = "recurring";
                    })();
                  }}
                >
                  <strong>{text("recurringTasks")}</strong>
                  <span>
                    {text("taskCount", { count: manager.recurringUserTasks.length })}
                  </span>
                </button>
                <button
                  type="button"
                  className={appClasses("manager-list-item", {
                    active: manager.selectedPlanTaskId === "completed",
                  })}
                  onClick={() => {
                    (() => {
                      manager.selectedPlanTaskId = "completed";
                    })();
                  }}
                >
                  <strong>{text("completedItems")}</strong>
                  <span>
                    {text("taskCount", { count: manager.completedUserTasks.length })}
                  </span>
                </button>
              </div>
              <div className={appClasses("task-nav-system")}>
                <span className={appClasses("manager-group-label")}>
                  {text("systemTasks")}
                </span>
                <button
                  type="button"
                  className={appClasses("manager-list-item", {
                    active: manager.selectedPlanTaskId === "heartbeat",
                  })}
                  onClick={() => {
                    (() => {
                      manager.selectedPlanTaskId = "heartbeat";
                    })();
                  }}
                >
                  <strong>{text("heartbeat")}</strong>
                  <span>{manager.taskStatusLabel(manager.heartbeatTask)}</span>
                </button>
              </div>
            </aside>
            <section className={appClasses("manager-detail settings-detail")}>
              {manager.isLoadingPlan && !manager.tasksConfig && (!manager.isUserTaskPanel || !manager.hasAccountTasks) ? (
                <div className={appClasses("manager-empty detail")}>
                  {text("loadingTasks")}
                </div>
              ) : !manager.tasksConfig && (!manager.isUserTaskPanel || !manager.hasAccountTasks) ? (
                <div className={appClasses("manager-empty detail")}>
                  {text("loadTasksFailed")}
                </div>
              ) : (
                <>
                  {manager.selectedPlanTaskId === "heartbeat" ? (
                    <>
                      <div className={appClasses("settings-section")}>
                        <div className={appClasses("settings-section-head")}>
                          <strong>{text("heartbeat")}</strong>
                          <span>
                            {manager.taskScheduleLabel(manager.heartbeatTask)}
                          </span>
                        </div>
                        <label
                          className={appClasses("check-line compact-check")}
                        >
                          <input
                            checked={manager.planForm.heartbeat.enabled}
                            type="checkbox"
                            onChange={(event) => {
                              (() => {
                                manager.planForm.heartbeat.enabled =
                                  event.currentTarget.checked;
                              })();
                            }}
                          />
                          <span>{text("enableHeartbeat")}</span>
                        </label>
                        <div className={appClasses("settings-grid")}>
                          <div className={appClasses("list-row")}>
                            <strong>{text("status")}</strong>
                            <span>
                              {manager.taskStatusLabel(manager.heartbeatTask)}
                            </span>
                          </div>
                          <div className={appClasses("list-row")}>
                            <strong>{text("lastRun")}</strong>
                            <span>
                              {manager.heartbeatTask?.lastRunAt
                                ? manager.heartbeatTask.lastRunAt
                                : text("noneYet")}
                            </span>
                          </div>
                          <div className={appClasses("list-row")}>
                            <strong>{text("nextRun")}</strong>
                            <span>
                              {manager.heartbeatTask?.nextRunAt
                                ? manager.heartbeatTask.nextRunAt
                                : text("noneYet")}
                            </span>
                          </div>
                          <div className={appClasses("list-row")}>
                            <strong>{text("failureCount")}</strong>
                            <span>
                              {manager.heartbeatTask?.failureCount ?? 0}
                            </span>
                          </div>
                        </div>
                        <div
                          className={appClasses("settings-grid compact-fields")}
                        >
                          <label className={appClasses("field-line")}>
                            {text("intervalMinutes")}
                            <input
                              value={manager.planMinutes(
                                "heartbeat",
                                "intervalMs",
                              )}
                              type="number"
                              min="1"
                              step="1"
                              onInput={(event) => {
                                (() => {
                                  manager.setPlanMinutes(
                                    "heartbeat",
                                    "intervalMs",
                                    event as unknown as Event,
                                  );
                                })();
                              }}
                            />
                          </label>
                          <label className={appClasses("field-line")}>
                            {text("firstDelayMinutes")}
                            <input
                              value={manager.planMinutes(
                                "heartbeat",
                                "firstDelayMs",
                              )}
                              type="number"
                              min="0"
                              step="1"
                              onInput={(event) => {
                                (() => {
                                  manager.setPlanMinutes(
                                    "heartbeat",
                                    "firstDelayMs",
                                    event as unknown as Event,
                                  );
                                })();
                              }}
                            />
                          </label>
                          <label className={appClasses("field-line")}>
                            {text("failureThreshold")}
                            <input
                              value={
                                manager.planForm.heartbeat.maxFailures ?? ""
                              }
                              type="number"
                              min="0"
                              max="100"
                              step="1"
                              onChange={(event) => {
                                (() => {
                                  manager.planForm.heartbeat.maxFailures =
                                    Number(event.currentTarget.value);
                                })();
                              }}
                            />
                          </label>
                        </div>
                        <label className={appClasses("field-line wide-field")}>
                          {text("heartbeatInstructions")}
                          <textarea
                            value={manager.planForm.heartbeat.prompt ?? ""}
                            rows={8}
                            className={appClasses("plan-prompt-textarea")}
                            onChange={(event) => {
                              (() => {
                                manager.planForm.heartbeat.prompt = event
                                  .currentTarget
                                  .value as typeof manager.planForm.heartbeat.prompt;
                              })();
                            }}
                          />
                        </label>
                        <p className={appClasses("settings-note")}>
                          {
                            text("heartbeatHint")
                          }
                        </p>
                        <TaskConditionsEditor
                          modelValue={manager.planForm.heartbeat.conditions}
                          onUpdateModelValue={(event) => {
                            (() => {
                              manager.planForm.heartbeat.conditions = event;
                            })();
                          }}
                        />
                        {manager.planRunsForTask("heartbeat").length > 0 ? (
                          <div
                            className={appClasses("plan-run-list compact-list")}
                          >
                            {(
                              manager
                                .planRunsForTask("heartbeat")
                                .slice(0, 5) ?? []
                            ).map((run) => (
                              <div
                                key={run.runId}
                                className={appClasses(
                                  "plan-run-row compact",
                                  manager.runStatusClass(run),
                                )}
                              >
                                <span
                                  className={appClasses(
                                    "plan-run-status",
                                    manager.runStatusClass(run),
                                  )}
                                >
                                  {manager.runStatusLabel(run)}
                                </span>
                                <strong title={manager.runTimelineLabel(run) || undefined}>{manager.runTimeLabel(run)}</strong>
                                <em>
                                  {manager.runTriggerLabel(run)}
                                  {" · "}
                                  {manager.runDeliveryLabel(run)}
                                  {" · "}
                                  {manager.runDurationLabel(run)}
                                </em>
                                <p>
                                  {manager.runMessagePreview(run) || text("noOutput")}
                                </p>
                              </div>
                            ))}
                          </div>
                        ) : null}
                        {manager.heartbeatTask?.lastError ? (
                          <p className={appClasses("settings-note error")}>
                            {manager.heartbeatTask.lastError}
                          </p>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <>
                      <div
                        className={appClasses(
                          "settings-section task-board-section",
                          {
                            "with-entry":
                              manager.selectedPlanTaskId === "custom" ||
                              manager.isTaskDraftVisible,
                          },
                        )}
                      >
                        <div className={appClasses("settings-section-head")}>
                          <strong>{manager.selectedUserTaskPanelTitle}</strong>
                          <span>
                            {text("taskCount", { count: manager.selectedUserTaskPanelCount })}
                          </span>
                        </div>
                        {manager.visibleUserTasks.length === 0 ? (
                          <div className={appClasses("manager-empty detail")}>
                            {text("noTasks")}
                          </div>
                        ) : (
                          <div
                            className={appClasses(
                              "settings-resource-list task-list",
                            )}
                          >
                            {(manager.visibleUserTasks ?? []).map((task) => (
                              <div
                                data-task-id={task.id}
                                key={task.id}
                                className={appClasses("task-note-row", {
                                  completed: task.completed,
                                  running: manager.hasActiveTaskRun(task),
                                })}
                              >
                                <div className={appClasses("task-note-head")}>
                                  {manager.editingTaskId === task.id ? (
                                    <form
                                      className={appClasses("task-title-edit")}
                                      onSubmit={(event) => {
                                        (() => {
                                          event.preventDefault();
                                          void manager.saveTaskTitleEdit(task);
                                        })();
                                      }}
                                    >
                                      <input
                                        value={manager.taskTitleDraft ?? ""}
                                        type="text"
                                        onChange={(event) => {
                                          (() => {
                                            manager.taskTitleDraft = event
                                              .currentTarget
                                              .value as typeof manager.taskTitleDraft;
                                          })();
                                        }}
                                      />
                                      <button
                                        type="submit"
                                        disabled={
                                          manager.taskMutationId === task.id ||
                                          !manager.taskTitleDraft.trim()
                                        }
                                        className={appClasses("primary")}
                                      >
                                        {text("save")}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          (() => {
                                            manager.cancelTaskTitleEdit();
                                          })();
                                        }}
                                      >
                                        {text("cancel")}
                                      </button>
                                    </form>
                                  ) : (
                                    <div
                                      className={appClasses("task-note-main")}
                                    >
                                      <strong>
                                        <span
                                          className={appClasses(
                                            "task-note-title-text",
                                          )}
                                        >
                                          {task.title || task.id}
                                        </span>
                                        {!task.botTarget && <button
                                          type="button"
                                          title={text("editContent")}
                                          aria-label={text("editContent")}
                                          disabled={
                                            manager.taskMutationId === task.id
                                          }
                                          className={appClasses(
                                            "task-inline-icon",
                                          )}
                                          onClick={() => {
                                            (() => {
                                              manager.startTaskTitleEdit(task);
                                            })();
                                          }}
                                        >
                                          <svg
                                            viewBox="0 0 24 24"
                                            aria-hidden="true"
                                          >
                                            <path d="M12 20h9" />
                                            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                                          </svg>
                                        </button>}
                                      </strong>
                                    </div>
                                  )}
                                  {!task.botTarget && <label
                                    title={
                                      task.completed ? text("markIncomplete") : text("markComplete")
                                    }
                                    className={appClasses(
                                      "task-complete-check",
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={task.completed}
                                      disabled={
                                        manager.taskMutationId === task.id
                                      }
                                      onChange={(event) => {
                                        (() => {
                                          void manager.setUserTaskCompletedFromEvent(
                                            task,
                                            event as unknown as Event,
                                          );
                                        })();
                                      }}
                                    />
                                    <span>
                                      {task.completed ? text("completed") : text("finish")}
                                    </span>
                                  </label>}
                                </div>
                                <div className={appClasses("task-note-meta")}>
                                  <span
                                    className={appClasses("task-note-info")}
                                  >
                                    <em>{manager.taskTimelineLabel(task)}</em>
                                    <span
                                      className={appClasses("task-note-badges")}
                                    >
                                      {manager.taskBadges(task).map(({ key, label, tone }) => (
                                        <small key={key} className={tone}>
                                          {label}
                                        </small>
                                      ))}
                                    </span>
                                  </span>
                                  <span
                                    className={appClasses("task-note-actions", {
                                      confirming:
                                        manager.deletingTaskId === task.id,
                                    })}
                                  >
                                    {manager.deletingTaskId === task.id ? (
                                      <>
                                        <small
                                          className={appClasses(
                                            "task-delete-text",
                                          )}
                                        >
                                          {text("confirmDelete")}
                                        </small>
                                        <button
                                          type="button"
                                          disabled={
                                            manager.taskMutationId === task.id
                                          }
                                          className={appClasses("danger")}
                                          onClick={() => {
                                            (() => {
                                              void manager.confirmDeleteUserTask(
                                                task,
                                              );
                                            })();
                                          }}
                                        >
                                          {text("delete")}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={
                                            manager.taskMutationId === task.id
                                          }
                                          onClick={() => {
                                            (() => {
                                              manager.cancelDeleteUserTask();
                                            })();
                                          }}
                                        >
                                          {text("cancel")}
                                        </button>
                                      </>
                                    ) : (
                                      <>
                                        {!manager.isExecutableTask(task) &&
                                        !task.completed ? (
                                          <button
                                            type="button"
                                            disabled={
                                              manager.taskMutationId === task.id
                                            }
                                            onClick={() => {
                                              (() => {
                                                void manager.createTaskDraftFromTask(
                                                  task,
                                                );
                                              })();
                                            }}
                                          >
                                            {text("convertToTask")}
                                          </button>
                                        ) : null}
                                        {manager.isExecutableTask(task) &&
                                        !task.completed ? (
                                          <button
                                            type="button"
                                            disabled={
                                              manager.taskMutationId === task.id
                                            }
                                            onClick={() => {
                                              (() => {
                                                void manager.createTaskDraftFromTask(
                                                  task,
                                                );
                                              })();
                                            }}
                                          >
                                            {text("taskDetails")}
                                          </button>
                                        ) : null}
                                        <button
                                          type="button"
                                          disabled={
                                            manager.taskMutationId === task.id
                                          }
                                          onClick={() => {
                                            (() => {
                                              manager.startDeleteUserTask(task);
                                            })();
                                          }}
                                        >
                                          {text("delete")}
                                        </button>
                                      </>
                                    )}
                                  </span>
                                </div>
                                {manager.planRunsForTask(task.id).length > 0 ? (
                                  <div
                                    className={appClasses(
                                      "plan-run-list compact-list",
                                    )}
                                  >
                                    {(
                                      manager
                                        .planRunsForTask(task.id)
                                        .slice(0, 3) ?? []
                                    ).map((run) => (
                                      <div
                                        key={run.runId}
                                        className={appClasses(
                                          "plan-run-row compact",
                                          manager.runStatusClass(run),
                                        )}
                                      >
                                        <span
                                          className={appClasses(
                                            "plan-run-status",
                                            manager.runStatusClass(run),
                                          )}
                                        >
                                          {manager.runStatusLabel(run)}
                                        </span>
                                        <strong title={manager.runTimelineLabel(run) || undefined}>
                                          {manager.runTimeLabel(run)}
                                        </strong>
                                        <em>
                                          {manager.runTriggerLabel(run)}
                                          {" · "}
                                          {manager.runDeliveryLabel(run)}
                                          {" · "}
                                          {manager.runDurationLabel(run)}
                                        </em>
                                        <p>
                                          {manager.runMessagePreview(run) ||
                                            text("noOutput")}
                                        </p>
                                        {run.executionMode === "loop" ? (
                                          <div
                                            className={appClasses(
                                              "plan-loop-run",
                                            )}
                                          >
                                            <div
                                              className={appClasses(
                                                "plan-loop-head",
                                              )}
                                            >
                                              <span>
                                                {manager.loopRunSummary(run)}
                                              </span>
                                              <span
                                                className={appClasses(
                                                  "plan-loop-actions",
                                                )}
                                              >
                                                <button
                                                  type="button"
                                                  disabled={manager.loopRunMutationId.startsWith(
                                                    run.runId,
                                                  )}
                                                  onClick={() => {
                                                    (() => {
                                                      manager.toggleLoopRunExpanded(
                                                        run,
                                                      );
                                                    })();
                                                  }}
                                                >
                                                  {manager.isLoopRunExpanded(
                                                    run,
                                                  )
                                                    ? text("collapse")
                                                    : text("runDetails")}
                                                </button>
                                                {manager.canPauseLoopRun(
                                                  run,
                                                ) ? (
                                                  <button
                                                    type="button"
                                                    disabled={manager.loopRunMutationId.startsWith(
                                                      run.runId,
                                                    )}
                                                    onClick={() => {
                                                      (() => {
                                                        void manager.controlLoopRun(
                                                          run,
                                                          "pause",
                                                        );
                                                      })();
                                                    }}
                                                  >
                                                    {text("pause")}
                                                  </button>
                                                ) : null}
                                                {manager.canResumeLoopRun(
                                                  run,
                                                ) ? (
                                                  <button
                                                    type="button"
                                                    disabled={manager.loopRunMutationId.startsWith(
                                                      run.runId,
                                                    )}
                                                    className={appClasses(
                                                      "primary",
                                                    )}
                                                    onClick={() => {
                                                      (() => {
                                                        void manager.controlLoopRun(
                                                          run,
                                                          "resume",
                                                        );
                                                      })();
                                                    }}
                                                  >
                                                    {text("resume")}
                                                  </button>
                                                ) : null}
                                                {manager.canCancelLoopRun(
                                                  run,
                                                ) ? (
                                                  <button
                                                    type="button"
                                                    disabled={manager.loopRunMutationId.startsWith(
                                                      run.runId,
                                                    )}
                                                    className={appClasses(
                                                      "danger",
                                                    )}
                                                    onClick={() => {
                                                      (() => {
                                                        void manager.controlLoopRun(
                                                          run,
                                                          "cancel",
                                                        );
                                                      })();
                                                    }}
                                                  >
                                                    {text("cancel")}
                                                  </button>
                                                ) : null}
                                              </span>
                                            </div>
                                            {manager.isLoopRunExpanded(run) ? (
                                              <div
                                                className={appClasses(
                                                  "plan-loop-events",
                                                )}
                                              >
                                                {run.loopEvents.length === 0 ? (
                                                  <div
                                                    className={appClasses(
                                                      "plan-loop-empty",
                                                    )}
                                                  >
                                                    {text("noRounds")}
                                                  </div>
                                                ) : null}
                                                {(run.loopEvents ?? []).map(
                                                  (event) => (
                                                    <div
                                                      key={`${event.runId}-${event.step}-${event.createdAt}-${event.status}`}
                                                      className={appClasses(
                                                        "plan-loop-event",
                                                        event.status,
                                                      )}
                                                    >
                                                      <span>
                                                        {text("roundStatus", { round: event.step, status: manager.loopEventStatusLabel(event) })}
                                                      </span>
                                                      <em>
                                                        {event.durationMs ===
                                                        null
                                                          ? "-"
                                                          : manager.runDurationLabel(
                                                              {
                                                                ...run,
                                                                durationMs:
                                                                  event.durationMs,
                                                              },
                                                            )}
                                                      </em>
                                                      <p>
                                                        {manager.loopEventPreview(
                                                          event,
                                                        ) || text("noOutput")}
                                                      </p>
                                                    </div>
                                                  ),
                                                )}
                                              </div>
                                            ) : null}
                                          </div>
                                        ) : null}
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        )}
                        {manager.selectedPlanTaskId === "custom" && manager.tasksConfig ? (
                          <div className={appClasses("task-entry-panel")}>
                            <form
                              className={appClasses("task-capture")}
                              onSubmit={(event) => {
                                (() => {
                                  event.preventDefault();
                                  void manager.createUserTask();
                                })();
                              }}
                            >
                              <input
                                value={manager.newTaskText ?? ""}
                                type="text"
                                placeholder={text("captureExample")}
                                onChange={(event) => {
                                  (() => {
                                    manager.newTaskText = event.currentTarget
                                      .value as typeof manager.newTaskText;
                                  })();
                                }}
                              />
                              <button
                                type="submit"
                                disabled={
                                  manager.taskMutationId === "draft" ||
                                  manager.taskMutationId === "confirm" ||
                                  !manager.newTaskText.trim()
                                }
                                className={appClasses("primary")}
                              >
                                {manager.taskMutationId === "draft"
                                  ? text("parsing")
                                  : text("submit")}
                              </button>
                            </form>
                          </div>
                        ) : null}
                        {manager.taskDraft && manager.isTaskDraftVisible ? (
                          <div className={appClasses("task-draft-card")}>
                            <div className={appClasses("task-draft-head")}>
                              <strong>{manager.taskDraftTargetId ? text("taskDetails") : text("newTask")}</strong>
                              <span>
                                {manager.taskDraftSourceLabel(
                                  manager.taskDraft,
                                )}
                              </span>
                            </div>
                            <div className={appClasses("task-draft-grid")}>
                              <label className={appClasses("wide")}>
                                <strong>{text("taskContent")}</strong>
                                <input
                                  value={manager.taskDraft.title ?? ""}
                                  type="text"
                                  onChange={(event) => {
                                    (() => {
                                      if (!manager.taskDraft) return;
                                      manager.taskDraft.title = event
                                        .currentTarget
                                        .value as typeof manager.taskDraft.title;
                                    })();
                                  }}
                                />
                              </label>
                              {(targets.rows.targets.length || manager.taskDraft.botTarget) ? <label>
                                <strong>{text("target")}</strong>
                                <select aria-label={text("target")} value={manager.taskDraft.botTarget?.direction ?? ""} disabled={Boolean(manager.taskDraftTargetId)}
                                  onChange={event => manager.changeTaskTarget((event.target.value || undefined) as "send" | "push" | undefined)}>
                                  <option value="" disabled={!manager.tasksConfig}>{text("projectTask")}</option>
                                  {(manager.taskDraft.botTarget?.direction === "send" || targets.rows.targets.some(option => option.direction === "send")) &&
                                    <option value="send">{text("sendBotMessage")}</option>}
                                  {(manager.taskDraft.botTarget?.direction === "push" || targets.rows.targets.some(option => option.direction === "push")) &&
                                    <option value="push">{text("botPush")}</option>}
                                </select>
                              </label> : null}
                              {manager.taskDraft.botTarget ? <>
                                <BotTaskTargetFields target={manager.taskDraft.botTarget} options={targets.rows.targets}
                                  update={target => { if (manager.taskDraft) manager.taskDraft.botTarget = target; }} conversations={targets.conversations} />
                                <label className={appClasses("wide")}><strong>{manager.taskDraft.botTarget.direction === "send" ? text("messageToSend") : text("botInstruction")}</strong>
                                  <textarea rows={4} maxLength={4000} value={manager.taskDraft.prompt}
                                    onChange={event => { if (manager.taskDraft) manager.taskDraft.prompt = event.target.value; }} /></label>
                              </> : <label>
                                <strong>{text("type")}</strong>
                                <select
                                  value={manager.taskDraft.mode ?? ""}
                                  onChange={(event) => {
                                    (() => {
                                      if (!manager.taskDraft) return;
                                      manager.taskDraft.mode = event
                                        .currentTarget
                                        .value as typeof manager.taskDraft.mode;
                                    })();
                                    (() => {
                                      manager.normalizeTaskDraftSchedule();
                                    })();
                                  }}
                                >
                                  <option value="agent">{text("automatedTask")}</option>
                                  <option value="reminder">{text("reminder")}</option>
                                  <option value="todo">
                                    {text("todoOnly")}
                                  </option>
                                </select>
                              </label>}
                              {manager.taskDraft.mode !== "todo" ? (
                                <label>
                                  <strong>{text("time")}</strong>
                                  <select
                                    value={manager.taskDraft.scheduleKind}
                                    onChange={(event) => {
                                      (() => {
                                        manager.setTaskDraftScheduleKind(
                                          event as unknown as Event,
                                        );
                                      })();
                                    }}
                                  >
                                    {!manager.taskDraft.botTarget && <option value="none">{text("noTime")}</option>}
                                    <option value="once">{text("once")}</option>
                                    {manager.taskDraft.botTarget ? <option value="cron">{text("daily")}</option> : <><option value="interval">
                                      {text("regularInterval")}
                                    </option>
                                    <option value="preset">{text("commonPresets")}</option>
                                    <option value="cron">{text("advancedCron")}</option></>}
                                  </select>
                                </label>
                              ) : null}
                              {manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "once" ? (
                                <label>
                                  <strong>{text("onceTime")}</strong>
                                  <input
                                    value={manager.taskDraftOnceLocalValue()}
                                    type="datetime-local"
                                    onInput={(event) => {
                                      (() => {
                                        manager.setTaskDraftOnceAt(
                                          event as unknown as Event,
                                        );
                                      })();
                                    }}
                                  />
                                </label>
                              ) : null}
                              {manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "interval" ? (
                                <label>
                                  <strong>{text("repeatMinutes")}</strong>
                                  <input
                                    value={manager.taskDraftEveryMinutes()}
                                    type="number"
                                    min="1"
                                    step="1"
                                    onInput={(event) => {
                                      (() => {
                                        manager.setTaskDraftEveryMinutes(
                                          event as unknown as Event,
                                        );
                                      })();
                                    }}
                                  />
                                </label>
                              ) : null}
                              {manager.taskDraft.botTarget && manager.taskDraft.scheduleKind === "cron" && <label>
                                <strong>{text("dailyInZone", { zone: manager.taskDraft.botTarget.zone })}</strong>
                                <input type="time" value={manager.taskDraft.botTarget.time} onChange={event => {
                                  const draft = manager.taskDraft;
                                  if (draft?.botTarget) draft.botTarget.time = event.target.value;
                                }} />
                              </label>}
                              {!manager.taskDraft.botTarget && manager.taskDraft.mode === "agent" ? (
                                <label>
                                  <strong>{text("executionMode")}</strong>
                                  <select
                                    value={manager.taskDraft.delivery ?? ""}
                                    onChange={(event) => {
                                      (() => {
                                        if (!manager.taskDraft) return;
                                        manager.taskDraft.delivery = event
                                          .currentTarget
                                          .value as typeof manager.taskDraft.delivery;
                                      })();
                                    }}
                                  >
                                    <option value="headless">
                                      {text("runInBackground")}
                                    </option>
                                    <option value="new-session">
                                      {text("runInNewConversation")}
                                    </option>
                                    {manager.taskDraft.executionMode !==
                                    "loop" ? (
                                      <option value="current-session">
                                        {text("runInBoundConversation")}
                                      </option>
                                    ) : null}
                                  </select>
                                </label>
                              ) : null}
                              {manager.taskDraft.mode === "reminder" ? (
                                <label>
                                  <strong>{text("reminderChannel")}</strong>
                                  <select
                                    value={
                                      manager.taskDraft.channelTarget ?? ""
                                    }
                                    disabled={
                                      manager.taskChannelOptions.length === 0
                                    }
                                    onChange={(event) => {
                                      (() => {
                                        if (!manager.taskDraft) return;
                                        manager.taskDraft.channelTarget = event
                                          .currentTarget
                                          .value as typeof manager.taskDraft.channelTarget;
                                      })();
                                    }}
                                  >
                                    {manager.taskChannelOptions.length === 0 ? (
                                      <option value="">{text("noChannels")}</option>
                                    ) : null}
                                    {(manager.taskChannelOptions ?? []).map(
                                      (option) => (
                                        <option
                                          key={option.id}
                                          value={option.id}
                                        >
                                          {option.label}
                                        </option>
                                      ),
                                    )}
                                  </select>
                                </label>
                              ) : null}
                              {!manager.taskDraft.botTarget && manager.taskDraft.mode === "agent" ? (
                                <label>
                                  <strong>{text("executionStrategy")}</strong>
                                  <select
                                    value={
                                      manager.taskDraft.executionMode ?? ""
                                    }
                                    onChange={(event) => {
                                      (() => {
                                        if (!manager.taskDraft) return;
                                        manager.taskDraft.executionMode = event
                                          .currentTarget
                                          .value as typeof manager.taskDraft.executionMode;
                                      })();
                                    }}
                                  >
                                    <option value="single">{text("singleRun")}</option>
                                    <option value="loop">{text("longTask")}</option>
                                  </select>
                                </label>
                              ) : null}
                              {manager.taskDraft.mode === "agent" &&
                              manager.taskDraft.executionMode === "loop" ? (
                                <label>
                                  <strong>{text("maxRounds")}</strong>
                                  <input
                                    value={manager.taskDraft.loopMaxSteps ?? ""}
                                    type="number"
                                    min="1"
                                    max="20"
                                    step="1"
                                    onChange={(event) => {
                                      (() => {
                                        if (!manager.taskDraft) return;
                                        manager.taskDraft.loopMaxSteps = Number(
                                          event.currentTarget.value,
                                        );
                                      })();
                                    }}
                                  />
                                </label>
                              ) : null}
                              {manager.taskDraft.mode === "agent" &&
                              manager.taskDraft.executionMode === "loop" ? (
                                <label>
                                  <strong>{text("maxMinutes")}</strong>
                                  <input
                                    value={
                                      manager.taskDraft.loopMaxMinutes ?? ""
                                    }
                                    type="number"
                                    min="1"
                                    max="180"
                                    step="1"
                                    onChange={(event) => {
                                      (() => {
                                        if (!manager.taskDraft) return;
                                        manager.taskDraft.loopMaxMinutes =
                                          Number(event.currentTarget.value);
                                      })();
                                    }}
                                  />
                                </label>
                              ) : null}
                              {manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "preset" ? (
                                <div
                                  className={appClasses(
                                    "wide task-choice-grid compact",
                                  )}
                                >
                                  <strong>{text("preset")}</strong>
                                  <span>
                                    {(
                                      manager.taskSchedulePresetOptions ?? []
                                    ).map((preset) => (
                                      <button
                                        key={preset.id}
                                        type="button"
                                        className={appClasses({
                                          active:
                                            manager.taskDraft?.schedulePreset ===
                                            preset.id,
                                        })}
                                        onClick={() => {
                                          (() => {
                                            manager.setTaskDraftPreset(
                                              preset.id,
                                            );
                                          })();
                                        }}
                                      >
                                        {text(preset.label)}
                                      </button>
                                    ))}
                                  </span>
                                </div>
                              ) : null}
                              {!manager.taskDraft.botTarget && manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "cron" ? (
                                <label className={appClasses("wide")}>
                                  <strong>{text("cronExpression")}</strong>
                                  <input
                                    value={manager.taskDraft.cronExpr}
                                    type="text"
                                    placeholder="0 9 * * *"
                                    onInput={(event) => {
                                      (() => {
                                        manager.setTaskDraftCronExpr(
                                          event as unknown as Event,
                                        );
                                      })();
                                    }}
                                  />
                                </label>
                              ) : null}
                              {!manager.taskDraft.botTarget && manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "cron" ? (
                                <label>
                                  <strong>{text("timeZone")}</strong>
                                  <input
                                    value={manager.taskDraft.cronTz}
                                    type="text"
                                    placeholder="Asia/Shanghai"
                                    onInput={(event) => {
                                      (() => {
                                        manager.setTaskDraftCronTz(
                                          event as unknown as Event,
                                        );
                                      })();
                                    }}
                                  />
                                </label>
                              ) : null}
                              {manager.taskDraft.notes.length > 0 ? (
                                <div className={appClasses("wide")}>
                                  <strong>{text("note")}</strong>
                                  <span>
                                    {manager.taskDraft.notes.join("；")}
                                  </span>
                                </div>
                              ) : null}
                            </div>
                            <div className={appClasses("task-draft-actions")}>
                              <button
                                type="button"
                                disabled={manager.taskMutationId === "confirm"}
                                onClick={() => {
                                  (() => {
                                    manager.cancelTaskDraft();
                                  })();
                                }}
                              >
                                {text("cancel")}
                              </button>
                              <button
                                type="button"
                                disabled={manager.taskMutationId === "confirm"}
                                className={appClasses("primary")}
                                onClick={() => {
                                  (() => {
                                    void manager.confirmTaskDraft();
                                  })();
                                }}
                              >
                                {manager.taskMutationId === "confirm"
                                  ? text("saving")
                                  : text("confirmSave")}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </>
                  )}
                </>
              )}
            </section>
          </div>
        </main>
      </>
    ),
  };
}
