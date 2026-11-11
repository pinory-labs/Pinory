import "./TaskConditionsEditor.css";
import type { TaskConditions } from "./types";

type ListKey = "requireFiles" | "skipIfFilesExist" | "requireEnv" | "skipIfEnv";
const weekdays = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 0, label: "周日" },
];
const listFields: Array<{ key: ListKey; label: string; placeholder: string }> =
  [
    {
      key: "requireFiles",
      label: "这些文件都存在时执行",
      placeholder: "例如 README.md",
    },
    {
      key: "skipIfFilesExist",
      label: "这些文件任一存在时跳过",
      placeholder: "例如 .pi/paused",
    },
    {
      key: "requireEnv",
      label: "这些环境变量都存在时执行",
      placeholder: "每行一个变量名",
    },
    {
      key: "skipIfEnv",
      label: "这些环境变量任一存在时跳过",
      placeholder: "每行一个变量名",
    },
  ];
export default function TaskConditionsEditor({
  modelValue: conditions,
  onUpdateModelValue: update,
}: {
  modelValue: TaskConditions;
  onUpdateModelValue: (value: TaskConditions) => void;
}) {
  const change = (value: Partial<TaskConditions>) =>
    update({ ...conditions, ...value });
  return (
    <details className="task-conditions">
      <summary>执行条件</summary>
      <div className="task-conditions-fields">
        <p className="settings-note">
          条件不满足时跳过本次运行，稍后重试。留空表示不限制。
        </p>
        <label className="check-line">
          <input
            type="checkbox"
            checked={conditions.onlyWhenIdle === true}
            onChange={(event) =>
              change({ onlyWhenIdle: event.currentTarget.checked })
            }
          />
          <span>仅在 Agent 空闲时执行</span>
        </label>
        <fieldset className="task-condition-days">
          <legend>允许执行的星期</legend>
          {weekdays.map((day) => (
            <label key={day.value} className="check-line">
              <input
                type="checkbox"
                checked={conditions.daysOfWeek?.includes(day.value) === true}
                onChange={(event) => {
                  const days = new Set(conditions.daysOfWeek ?? []);
                  if (event.currentTarget.checked) days.add(day.value);
                  else days.delete(day.value);
                  change({ daysOfWeek: [...days] });
                }}
              />
              <span>{day.label}</span>
            </label>
          ))}
        </fieldset>
        <div className="task-condition-windows">
          <div className="settings-section-head">
            <strong>允许执行的时段</strong>
            <button
              type="button"
              onClick={() =>
                change({
                  timeWindows: [
                    ...(conditions.timeWindows ?? []),
                    { start: "09:00", end: "18:00" },
                  ],
                })
              }
            >
              添加时段
            </button>
          </div>
          <p className="settings-note">
            按本机时间执行，结束时间早于开始时间表示跨午夜。
          </p>
          {conditions.timeWindows?.map((window, index) => (
            <div key={index} className="task-condition-window">
              {(["start", "end"] as const).map((field) => (
                <label key={field} className="field-line">
                  {field === "start" ? "开始" : "结束"}
                  <input
                    type="time"
                    value={window[field]}
                    onChange={(event) =>
                      change({
                        timeWindows: conditions.timeWindows?.map((item, i) =>
                          i === index
                            ? { ...item, [field]: event.currentTarget.value }
                            : item,
                        ),
                      })
                    }
                  />
                </label>
              ))}
              <button
                type="button"
                aria-label={`移除时段 ${index + 1}`}
                onClick={() =>
                  change({
                    timeWindows: conditions.timeWindows?.filter(
                      (_, i) => i !== index,
                    ),
                  })
                }
              >
                移除
              </button>
            </div>
          ))}
        </div>
        <div className="settings-grid">
          {listFields.map((field) => (
            <label key={field.key} className="field-line">
              {field.label}
              <textarea
                value={conditions[field.key]?.join("\n") ?? ""}
                rows={3}
                placeholder={field.placeholder}
                onChange={(event) =>
                  change({
                    [field.key]: event.currentTarget.value
                      .split(/\r?\n/)
                      .map((line) => line.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
          ))}
        </div>
        <label className="field-line">
          未满足条件时重试（秒）
          <input
            type="number"
            min={5}
            max={2592000}
            step={1}
            placeholder="默认 300 秒"
            value={
              conditions.retryAfterMs === undefined
                ? ""
                : conditions.retryAfterMs / 1000
            }
            onChange={(event) =>
              change({
                retryAfterMs: event.currentTarget.value.trim()
                  ? Number(event.currentTarget.value) * 1000
                  : undefined,
              })
            }
          />
        </label>
        <p className="settings-note">
          文件路径可用项目相对路径或绝对路径，每行一项；环境变量每行填一个名称。
        </p>
      </div>
    </details>
  );
}
