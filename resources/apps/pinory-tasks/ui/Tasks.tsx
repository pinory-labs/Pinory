import {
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
    init(context, theme) {
      hostContext = context;
      ui.dark = theme === "dark";
      ui.active = context.active;
      void client.withLoading(() => manager.loadTasksConfig());
    },
    changed(context, theme) {
      hostContext = context;
      ui.dark = theme === "dark";
      const becameVisible = !ui.active && context.active;
      ui.active = context.active;
      if (becameVisible) void manager.loadTasksConfig({ silent: true });
    },
    resourcesChanged() {
      void manager.loadTasksConfig({ silent: true });
    },
  });
  const manager = createTaskManager({
    panelVisible: () => ui.active,
    callApi: (body) => {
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
          throw new Error("请先选择会话，再保存当前会话任务");
        body = {
          ...body,
          sessionTarget: {
            sessionId: hostContext.sessionId,
            createSession: hostContext.sessionPending === true,
          },
        };
      }
      return client.request("tasks", body);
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
          !manager.tasksConfig?.tasks.some((task) => task.id === args.id)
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
          draft: manager.taskDraft,
        };
      },
    },
    {
      name: "refresh",
      description: "Read current task data without discarding unsaved forms",
      inputSchema: { type: "object" },
      async execute() {
        await manager.loadTasksConfig({ silent: true });
        return { status: "applied" };
      },
    },
  ]);
  disposers.push(
    reaction(
      () => toJS((() => [manager.selectedPlanTaskId, manager.taskDraft])()),
      () => {
        void client.updateContext({
          selectedTask: manager.selectedPlanTaskId,
          draft: manager.taskDraft,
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
            <strong>{"任务"}</strong>
            <span className={appClasses("task-toolbar-actions")}>
              {manager.planSaveStatus ? (
                <span role="status">{manager.planSaveStatus}</span>
              ) : null}
              <button
                type="button"
                disabled={
                  manager.isLoadingPlan ||
                  manager.isSavingPlan ||
                  !!manager.taskMutationId
                }
                onClick={() => {
                  (() => {
                    void manager.loadTasksConfig({ silent: true });
                  })();
                }}
              >
                {"刷新"}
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
                  {manager.isSavingPlan ? "保存中" : "保存设置"}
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
                  <strong>{"待办事项"}</strong>
                  <span>
                    {manager.openUserTasks.length}
                    {" 条"}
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
                  <strong>{"未完成任务"}</strong>
                  <span>
                    {manager.openTaskItems.length}
                    {" 条"}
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
                  <strong>{"周期任务"}</strong>
                  <span>
                    {manager.recurringUserTasks.length}
                    {" 条"}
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
                  <strong>{"已完成事项"}</strong>
                  <span>
                    {manager.completedUserTasks.length}
                    {" 条"}
                  </span>
                </button>
              </div>
              <div className={appClasses("task-nav-system")}>
                <span className={appClasses("manager-group-label")}>
                  {"系统任务"}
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
                  <strong>{"心跳"}</strong>
                  <span>{manager.taskStatusLabel(manager.heartbeatTask)}</span>
                </button>
              </div>
            </aside>
            <section className={appClasses("manager-detail settings-detail")}>
              {manager.isLoadingPlan && !manager.tasksConfig ? (
                <div className={appClasses("manager-empty detail")}>
                  {"正在加载任务..."}
                </div>
              ) : !manager.tasksConfig ? (
                <div className={appClasses("manager-empty detail")}>
                  {"无法加载任务，请点击刷新重试。"}
                </div>
              ) : (
                <>
                  {manager.selectedPlanTaskId === "heartbeat" ? (
                    <>
                      <div className={appClasses("settings-section")}>
                        <div className={appClasses("settings-section-head")}>
                          <strong>{"心跳"}</strong>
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
                          <span>{"启用心跳巡检"}</span>
                        </label>
                        <div className={appClasses("settings-grid")}>
                          <div className={appClasses("list-row")}>
                            <strong>{"状态"}</strong>
                            <span>
                              {manager.taskStatusLabel(manager.heartbeatTask)}
                            </span>
                          </div>
                          <div className={appClasses("list-row")}>
                            <strong>{"上次运行"}</strong>
                            <span>
                              {manager.heartbeatTask?.lastRunAt
                                ? manager.heartbeatTask.lastRunAt
                                : "暂无"}
                            </span>
                          </div>
                          <div className={appClasses("list-row")}>
                            <strong>{"下次运行"}</strong>
                            <span>
                              {manager.heartbeatTask?.nextRunAt
                                ? manager.heartbeatTask.nextRunAt
                                : "暂无"}
                            </span>
                          </div>
                          <div className={appClasses("list-row")}>
                            <strong>{"失败次数"}</strong>
                            <span>
                              {manager.heartbeatTask?.failureCount ?? 0}
                            </span>
                          </div>
                        </div>
                        <div
                          className={appClasses("settings-grid compact-fields")}
                        >
                          <label className={appClasses("field-line")}>
                            {" 周期（分钟） "}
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
                            {" 首次延迟（分钟） "}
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
                            {" 失败提醒阈值 "}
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
                          {" 心跳巡检说明 "}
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
                            "心跳只做轻量巡检和提醒；提示词覆盖在这里编辑并保存。"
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
                                <strong>{manager.runTimeLabel(run)}</strong>
                                <em>
                                  {manager.runTriggerLabel(run)}
                                  {" · "}
                                  {manager.runDeliveryLabel(run)}
                                  {" · "}
                                  {manager.runDurationLabel(run)}
                                </em>
                                <p>
                                  {manager.runMessagePreview(run) || "无输出"}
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
                            {manager.selectedUserTaskPanelCount}
                            {" 条"}
                          </span>
                        </div>
                        {manager.visibleUserTasks.length === 0 ? (
                          <div className={appClasses("manager-empty detail")}>
                            {"暂无任务。"}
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
                                        {"保存"}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          (() => {
                                            manager.cancelTaskTitleEdit();
                                          })();
                                        }}
                                      >
                                        {"取消"}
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
                                        <button
                                          type="button"
                                          title="修改内容"
                                          aria-label="修改内容"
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
                                        </button>
                                      </strong>
                                    </div>
                                  )}
                                  <label
                                    title={
                                      task.completed ? "取消完成" : "标记完成"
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
                                      {task.completed ? "已完成" : "完成"}
                                    </span>
                                  </label>
                                </div>
                                <div className={appClasses("task-note-meta")}>
                                  <span
                                    className={appClasses("task-note-info")}
                                  >
                                    <em>{manager.taskTimelineLabel(task)}</em>
                                    <span
                                      className={appClasses("task-note-badges")}
                                    >
                                      {(
                                        manager.taskBadgeLabels(task) ?? []
                                      ).map((label) => (
                                        <small
                                          key={label}
                                          className={appClasses(
                                            manager.taskBadgeClass(label),
                                          )}
                                        >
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
                                          {"确认删除？"}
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
                                          {"删除"}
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
                                          {"取消"}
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
                                            {"转任务"}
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
                                            {"任务详情"}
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
                                          {"删除"}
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
                                        <strong>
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
                                            "无输出"}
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
                                                    ? "收起"
                                                    : "过程"}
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
                                                    {"暂停"}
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
                                                    {"继续"}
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
                                                    {"取消"}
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
                                                    {"暂无轮次记录"}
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
                                                        {"第 "}
                                                        {event.step}
                                                        {" 轮 · "}
                                                        {manager.loopEventStatusLabel(
                                                          event,
                                                        )}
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
                                                        ) || "无输出"}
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
                        {manager.selectedPlanTaskId === "custom" ? (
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
                                placeholder="记录任务，例如：明天上午 9 点提醒我检查日志"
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
                                  ? "解析中"
                                  : "提交"}
                              </button>
                            </form>
                          </div>
                        ) : null}
                        {manager.taskDraft && manager.isTaskDraftVisible ? (
                          <div className={appClasses("task-draft-card")}>
                            <div className={appClasses("task-draft-head")}>
                              <strong>{"解析确认"}</strong>
                              <span>
                                {manager.taskDraftSourceLabel(
                                  manager.taskDraft,
                                )}
                              </span>
                            </div>
                            <div className={appClasses("task-draft-grid")}>
                              <label className={appClasses("wide")}>
                                <strong>{"任务内容"}</strong>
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
                              <label>
                                <strong>{"类型"}</strong>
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
                                  <option value="agent">{"自动任务"}</option>
                                  <option value="reminder">{"提醒"}</option>
                                  <option value="todo">
                                    {"待办事项（不提醒不执行）"}
                                  </option>
                                </select>
                              </label>
                              {manager.taskDraft.mode !== "todo" ? (
                                <label>
                                  <strong>{"时间"}</strong>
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
                                    <option value="none">{"无时间"}</option>
                                    <option value="once">{"一次性"}</option>
                                    <option value="interval">
                                      {"间隔周期"}
                                    </option>
                                    <option value="preset">{"常用预设"}</option>
                                    <option value="cron">{"高级 cron"}</option>
                                  </select>
                                </label>
                              ) : null}
                              {manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "once" ? (
                                <label>
                                  <strong>{"一次性时间"}</strong>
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
                                  <strong>{"周期分钟"}</strong>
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
                              {manager.taskDraft.mode === "agent" ? (
                                <label>
                                  <strong>{"执行方式"}</strong>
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
                                      {"后台执行"}
                                    </option>
                                    <option value="new-session">
                                      {"新会话执行"}
                                    </option>
                                    {manager.taskDraft.executionMode !==
                                    "loop" ? (
                                      <option value="current-session">
                                        {"在绑定会话执行"}
                                      </option>
                                    ) : null}
                                  </select>
                                </label>
                              ) : null}
                              {manager.taskDraft.mode === "reminder" ? (
                                <label>
                                  <strong>{"提醒通道"}</strong>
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
                                      <option value="">{"无可用通道"}</option>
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
                              {manager.taskDraft.mode === "agent" ? (
                                <label>
                                  <strong>{"执行策略"}</strong>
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
                                    <option value="single">{"普通执行"}</option>
                                    <option value="loop">{"长任务"}</option>
                                  </select>
                                </label>
                              ) : null}
                              {manager.taskDraft.mode === "agent" &&
                              manager.taskDraft.executionMode === "loop" ? (
                                <label>
                                  <strong>{"最大轮次"}</strong>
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
                                  <strong>{"最长分钟"}</strong>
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
                                  <strong>{"预设"}</strong>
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
                                        {preset.label}
                                      </button>
                                    ))}
                                  </span>
                                </div>
                              ) : null}
                              {manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "cron" ? (
                                <label className={appClasses("wide")}>
                                  <strong>{"cron 表达式"}</strong>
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
                              {manager.taskDraft.mode !== "todo" &&
                              manager.taskDraft.scheduleKind === "cron" ? (
                                <label>
                                  <strong>{"时区"}</strong>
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
                                  <strong>{"备注"}</strong>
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
                                {"取消"}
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
                                  ? "保存中"
                                  : "确认保存"}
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
