import { useUiText } from "../app/interface-messages";
import { useId, useState } from "react";
import { configFieldText as fieldText, readConfigFieldInput, splitModelPatterns, type ExtensionConfigField } from "../app/extension-config";

export type ExtensionConfigFormProps = {
  fields: ExtensionConfigField[];
  modelOptions?: (field: ExtensionConfigField) => { value: string; label: string; provider?: string; providerLabel?: string }[];
  onUpdate: (field: ExtensionConfigField, value: unknown) => void;
};

export function ExtensionConfigForm({ fields, modelOptions = () => [], onUpdate }: ExtensionConfigFormProps) {
  const text = useUiText();
  const formId = useId();
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const input = (field: ExtensionConfigField, target: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) => {
    onUpdate(field, readConfigFieldInput(field, target as HTMLInputElement));
  };
  const arrayInput = (field: ExtensionConfigField, value: string, checked: boolean) => {
    const values = Array.isArray(field.value) ? field.value.filter((item): item is string => typeof item === "string") : [];
    onUpdate(field, toggled(values, value, checked));
  };
  const fallbackValues = (field: ExtensionConfigField) => Array.isArray(field.value) ? field.value.map(String) : splitModelPatterns(fieldText(field));
  const fallbackInput = (field: ExtensionConfigField, value: string, checked: boolean) => {
    const values = toggled(fallbackValues(field), value, checked);
    onUpdate(field, field.type === "array" ? values : values.join(","));
  };

  return <div className="plugin-config-form">
    {fields.map(field => {
      const fieldId = `${formId}-${field.path}`;
      const controlLabel = { "aria-labelledby": `${fieldId}-label`, "aria-describedby": field.help ? `${fieldId}-help` : undefined };
      return <div key={field.path} className={`plugin-config-field${field.type === "boolean" ? " boolean" : ""}${field.multiline || ["object", "array", "json"].includes(field.type) || field.help.length > 16 ? " wide" : ""}`}>
      <span><strong id={controlLabel["aria-labelledby"]}>{field.label}</strong>{field.help && <em id={controlLabel["aria-describedby"]}>{field.help}</em>}</span>
      {field.type === "boolean"
        ? <input {...controlLabel} type="checkbox" checked={Boolean(field.value)} onChange={event => input(field, event.currentTarget)} />
        : field.type === "enum"
          ? <select {...controlLabel} value={fieldText(field)} onChange={event => input(field, event.currentTarget)}>
            {!field.enumValues.includes("") && <option value="">{text("defaultValue")}</option>}
            {field.enumValues.map(value => <option key={value} value={value}>{field.enumLabels[value] ?? value}</option>)}
          </select>
          : field.type === "array" && field.itemEnumValues.length
            ? <div {...controlLabel} role="group" className="plugin-model-checklist plugin-array-checklist">
              {field.itemEnumValues.map(value => <label key={value}>
                <input type="checkbox" checked={Array.isArray(field.value) && field.value.includes(value)} onChange={event => arrayInput(field, value, event.currentTarget.checked)} />
                <span>{field.itemEnumLabels[value] ?? value}</span><em>{value}</em>
              </label>)}
            </div>
            : field.type === "number" || field.type === "integer"
              ? <input {...controlLabel} type="number" value={fieldText(field)} onChange={event => input(field, event.currentTarget)} />
              : field.path.endsWith(".model.primary")
                ? <select {...controlLabel} value={fieldText(field)} onChange={event => input(field, event.currentTarget)}>
                  <option value="">{text("defaultModel")}</option>
                  {modelOptions(field).map(option => <option key={option.value} value={option.value}>{option.label} · {option.providerLabel || option.provider}</option>)}
                </select>
                : field.path.endsWith(".model.fallbacks")
                  ? <details {...controlLabel} className="plugin-model-multiselect">
                    <summary>{fallbackValues(field).length ? text("fallbackModelCount", { v1: fallbackValues(field).length }) : text("noFallbackModelsSelected")}</summary>
                    <div className="plugin-model-checklist">
                      {modelOptions(field).map(option => <label key={option.value}>
                        <input type="checkbox" checked={fallbackValues(field).includes(option.value)} onChange={event => fallbackInput(field, option.value, event.currentTarget.checked)} />
                        <span>{option.label}</span><em>{option.value}</em>
                      </label>)}
                      {!modelOptions(field).length && <small>{text("noModelOptions")}</small>}
                    </div>
                  </details>
                  : field.multiline
                    ? <textarea {...controlLabel} rows={4} value={fieldText(field)} placeholder={field.placeholder} onChange={event => input(field, event.currentTarget)} />
                    : field.sensitive
                      ? <span className="secret-input">
                        <input {...controlLabel} type={visible[field.path] ? "text" : "password"} value={fieldText(field)} placeholder={field.placeholder}
                          onChange={event => input(field, event.currentTarget)} />
                        <button type="button" title={visible[field.path] ? text("hideAction") : text("showAction")} aria-label={visible[field.path] ? text("hideAction") : text("showAction")}
                          onClick={() => setVisible(current => ({ ...current, [field.path]: !current[field.path] }))}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                        </button>
                      </span>
                      : ["object", "array", "json"].includes(field.type)
                        ? <textarea {...controlLabel} rows={5} value={fieldText(field)} onChange={event => input(field, event.currentTarget)} />
                        : <input {...controlLabel} type="text" value={fieldText(field)} placeholder={field.placeholder} onChange={event => input(field, event.currentTarget)} />}
      </div>;
    })}
  </div>;
}

function toggled(values: string[], value: string, checked: boolean) {
  return checked ? [...values.filter(item => item !== value), value] : values.filter(item => item !== value);
}
