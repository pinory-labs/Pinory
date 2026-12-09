import { language } from "./language";
import "./TaskConditionsEditor.css";
import type { TaskConditions } from "./types";

type ListKey = "requireFiles" | "skipIfFilesExist" | "requireEnv" | "skipIfEnv";
const weekdays = [
  { value: 1, label: "monday" },
  { value: 2, label: "tuesday" },
  { value: 3, label: "wednesday" },
  { value: 4, label: "thursday" },
  { value: 5, label: "friday" },
  { value: 6, label: "saturday" },
  { value: 0, label: "sunday" },
] as const;
const listFields: Array<{ key: ListKey; label: Parameters<typeof language.text>[0]; placeholder: Parameters<typeof language.text>[0] }> =
  [
    {
      key: "requireFiles",
      label: "requireFiles",
      placeholder: "requiredFilesExample",
    },
    {
      key: "skipIfFilesExist",
      label: "skipIfFiles",
      placeholder: "skipFilesExample",
    },
    {
      key: "requireEnv",
      label: "requireEnv",
      placeholder: "oneVariablePerLine",
    },
    {
      key: "skipIfEnv",
      label: "skipIfEnv",
      placeholder: "oneVariablePerLine",
    },
  ];
export default function TaskConditionsEditor({
  modelValue: conditions,
  onUpdateModelValue: update,
}: {
  modelValue: TaskConditions;
  onUpdateModelValue: (value: TaskConditions) => void;
}) {
  const text = language.useText();
  const change = (value: Partial<TaskConditions>) =>
    update({ ...conditions, ...value });
  return (
    <details className="task-conditions">
      <summary>{text("runConditions")}</summary>
      <div className="task-conditions-fields">
        <p className="settings-note">
          {text("runConditionsHint")}
        </p>
        <label className="check-line">
          <input
            type="checkbox"
            checked={conditions.onlyWhenIdle === true}
            onChange={(event) =>
              change({ onlyWhenIdle: event.currentTarget.checked })
            }
          />
          <span>{text("runWhenIdle")}</span>
        </label>
        <fieldset className="task-condition-days">
          <legend>{text("allowedDays")}</legend>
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
              <span>{text(day.label)}</span>
            </label>
          ))}
        </fieldset>
        <div className="task-condition-windows">
          <div className="settings-section-head">
            <strong>{text("allowedHours")}</strong>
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
              {text("addTimeWindow")}
            </button>
          </div>
          <p className="settings-note">
            {text("timeWindowHint")}
          </p>
          {conditions.timeWindows?.map((window, index) => (
            <div key={index} className="task-condition-window">
              {(["start", "end"] as const).map((field) => (
                <label key={field} className="field-line">
                  {field === "start" ? text("start") : text("end")}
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
                aria-label={text("removeTimeWindow", { v1: String(index + 1) })}
                onClick={() =>
                  change({
                    timeWindows: conditions.timeWindows?.filter(
                      (_, i) => i !== index,
                    ),
                  })
                }
              >
                {text("remove")}
              </button>
            </div>
          ))}
        </div>
        <div className="settings-grid">
          {listFields.map((field) => (
            <label key={field.key} className="field-line">
              {text(field.label)}
              <textarea
                value={conditions[field.key]?.join("\n") ?? ""}
                rows={3}
                placeholder={text(field.placeholder)}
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
          {text("retryWhenBlocked")}
          <input
            type="number"
            min={5}
            max={2592000}
            step={1}
            placeholder={text("retryDefault")}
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
          {text("conditionInputHint")}
        </p>
      </div>
    </details>
  );
}
