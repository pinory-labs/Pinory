import { useState } from "react";
import { configFieldText as fieldText, readConfigFieldInput, splitModelPatterns, type ExtensionConfigField } from "../app/extension-config";

export type ExtensionConfigFormProps = {
  fields: ExtensionConfigField[];
  modelOptions?: (field: ExtensionConfigField) => { value: string; label: string; provider?: string; providerLabel?: string }[];
  onUpdate: (field: ExtensionConfigField, value: unknown) => void;
};

export function ExtensionConfigForm({ fields, modelOptions = () => [], onUpdate }: ExtensionConfigFormProps) {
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
    {fields.map(field => <div key={field.path} className={`plugin-config-field${field.type === "boolean" ? " boolean" : ""}${field.multiline || ["object", "array", "json"].includes(field.type) || field.help.length > 16 ? " wide" : ""}`}>
      <span><strong>{field.label}</strong>{field.help && <em>{field.help}</em>}</span>
      {field.type === "boolean"
        ? <input type="checkbox" checked={Boolean(field.value)} onChange={event => input(field, event.currentTarget)} />
        : field.type === "enum"
          ? <select value={fieldText(field)} onChange={event => input(field, event.currentTarget)}>
            {!field.enumValues.includes("") && <option value="">默认</option>}
            {field.enumValues.map(value => <option key={value} value={value}>{field.enumLabels[value] ?? value}</option>)}
          </select>
          : field.type === "array" && field.itemEnumValues.length
            ? <div className="plugin-model-checklist plugin-array-checklist">
              {field.itemEnumValues.map(value => <label key={value}>
                <input type="checkbox" checked={Array.isArray(field.value) && field.value.includes(value)} onChange={event => arrayInput(field, value, event.currentTarget.checked)} />
                <span>{field.itemEnumLabels[value] ?? value}</span><em>{value}</em>
              </label>)}
            </div>
            : field.type === "number" || field.type === "integer"
              ? <input type="number" value={fieldText(field)} onChange={event => input(field, event.currentTarget)} />
              : field.path.endsWith(".model.primary")
                ? <select value={fieldText(field)} onChange={event => input(field, event.currentTarget)}>
                  <option value="">默认模型</option>
                  {modelOptions(field).map(option => <option key={option.value} value={option.value}>{option.label} · {option.providerLabel || option.provider}</option>)}
                </select>
                : field.path.endsWith(".model.fallbacks")
                  ? <details className="plugin-model-multiselect">
                    <summary>{fallbackValues(field).length ? `已选 ${fallbackValues(field).length} 个备用模型` : "未选择备用模型"}</summary>
                    <div className="plugin-model-checklist">
                      {modelOptions(field).map(option => <label key={option.value}>
                        <input type="checkbox" checked={fallbackValues(field).includes(option.value)} onChange={event => fallbackInput(field, option.value, event.currentTarget.checked)} />
                        <span>{option.label}</span><em>{option.value}</em>
                      </label>)}
                      {!modelOptions(field).length && <small>还没有可选模型。</small>}
                    </div>
                  </details>
                  : field.multiline
                    ? <textarea rows={4} value={fieldText(field)} placeholder={field.placeholder} onChange={event => input(field, event.currentTarget)} />
                    : field.sensitive
                      ? <span className="secret-input">
                        <input type={visible[field.path] ? "text" : "password"} value={fieldText(field)} placeholder={field.placeholder}
                          onChange={event => input(field, event.currentTarget)} />
                        <button type="button" title={visible[field.path] ? "隐藏" : "显示"} aria-label={visible[field.path] ? "隐藏" : "显示"}
                          onClick={() => setVisible(current => ({ ...current, [field.path]: !current[field.path] }))}>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                        </button>
                      </span>
                      : ["object", "array", "json"].includes(field.type)
                        ? <textarea rows={5} value={fieldText(field)} onChange={event => input(field, event.currentTarget)} />
                        : <input type="text" value={fieldText(field)} placeholder={field.placeholder} onChange={event => input(field, event.currentTarget)} />}
    </div>)}
  </div>;
}

function toggled(values: string[], value: string, checked: boolean) {
  return checked ? [...values.filter(item => item !== value), value] : values.filter(item => item !== value);
}
