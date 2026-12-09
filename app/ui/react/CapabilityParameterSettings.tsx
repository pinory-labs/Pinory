import { useUiText } from "../app/interface-messages";
import { useId, useMemo, useRef, useState, useEffect, type ChangeEvent } from "react";
import "./capability-parameter-settings.css";
import type { CapabilityModelConfig, ModelCapabilityKind } from "../app/types";
import { resolveMediaCapabilities, generationParameterTypes, type GenerationParameter, type GenerationParameterRule } from "../../shared/media-capabilities";
import { speechParameterRules } from "../../shared/provider-capabilities";
type DefaultField = GenerationParameterRule & {
    key: string;
    label: string;
    placeholder?: string;
    options?: (string | number | boolean)[];
    multiline?: boolean;
    unsupported?: boolean;
};
export type CapabilityParameterSettingsProps = {
    model: CapabilityModelConfig;
    kind: ModelCapabilityKind;
    onDefaultsChange: (value: CapabilityModelConfig["defaults"]) => void;
};
export function CapabilityParameterSettings(props: CapabilityParameterSettingsProps) {
  const text = useUiText();
    const voiceListId = useId();
    const voices = speechParameterRules(props.model.api).voice?.voices ?? [];
    const labels: Record<string, string> = {
        model: text("imageToolModelId"), input_fidelity: text("referenceImageFidelity"), moderation: text("moderationLevel"), watermark: text("watermark"), watermark_enabled: text("watermark"), prompt_extend: text("automaticPromptExpansion"), camera_fixed: text("fixedCamera"), return_last_frame: text("returnLastFrame"),
        size: text("imageSizeResolution"), aspectRatio: text("aspectRatio"), durationSeconds: text("durationSeconds"), quality: text("imageQuality"), format: text("imageFormat"),
        background: text("background"), outputCompression: text("outputCompression"), seed: text("randomSeed"), negativePrompt: text("negativePrompt"),
        audio: text("generateAudio"), count: text("imageCount"), creativity: text("creativity"), upscale: text("billableUpscale"),
        num_inference_steps: text("inferenceSteps"), guidance_scale: text("guidanceScale"), enable_safety_checker: text("safetyCheck"), enable_prompt_expansion: text("promptExpansion"),
        expand_prompt: text("promptExpansion"), enable_web_search: text("webSearch"), limit_generations: text("limitGenerations"), sync_mode: text("syncOutput"),
        safety_tolerance: text("safetyTolerance"), rendering_speed: text("renderingSpeed"), style: text("style"), thinking_level: text("reasoningEffort"), system_prompt: text("systemPromptLabel"),
        acceleration: text("acceleration"), colors: text("colorsJson"), background_color: text("backgroundColorsJson"), image_style_references: text("styleReferencesJson"),
        styles: text("kreaStyles"), moodboards: text("kreaMoodboards")
    };
    function savedValue(key: string): unknown {
        const defaults = props.model.defaults as Record<string, unknown> | undefined;
        return key.startsWith('native.') ? props.model.defaults?.nativeParameters?.[key.slice(7)] : defaults?.[key];
    }
    function field(key: string, label: string, rule: GenerationParameterRule | undefined): DefaultField {
        const saved = savedValue(key);
        const type = rule?.type ?? generationParameterTypes[key as GenerationParameter] ?? 'string';
        const options = type === 'boolean' ? [true, false] : rule?.values ? [...rule.values] : undefined;
        if (options && (typeof saved === 'string' || typeof saved === 'number' || typeof saved === 'boolean') && !options.includes(saved))
            options.unshift(saved);
        return { ...rule, key, label, type, options, unsupported: !rule, multiline: type === 'json' || ['prompt', 'instructions', 'negativePrompt', 'native.system_prompt'].includes(key),
            placeholder: type === 'json' ? text("jsonFieldHint") : text("blankUsesDefault") };
    }
    const fields = useMemo<DefaultField[]>(() => {
        if (props.kind === 'embedding')
            return [];
        if (props.kind === 'textToSpeech' || props.kind === 'speechToText') {
            const rules = speechParameterRules(props.model.api);
            const keys = [...new Set([...Object.keys(rules), ...Object.keys(props.model.defaults ?? {})])].filter(key => key !== 'nativeParameters');
            return keys.map(key => ({ ...field(key, rules[key]?.label ?? labels[key] ?? key, rules[key]), placeholder: rules[key]?.defaultValue ? text("parameterDefaultValue", { value: String(rules[key].defaultValue) }) : text("blankUsesDefault") }));
        }
        const { parameters, nativeParameters } = resolveMediaCapabilities(props.model);
        const keys = [...new Set([...Object.keys(parameters), ...Object.keys(props.model.defaults ?? {})])].filter(key => key !== 'nativeParameters');
        const common = keys.filter(key => parameters[key as GenerationParameter] || savedValue(key) !== undefined)
            .map(key => field(key, labels[key] ?? key, parameters[key as GenerationParameter] || undefined));
        const nativeKeys = [...new Set([...Object.keys(nativeParameters), ...Object.keys(props.model.defaults?.nativeParameters ?? {})])];
        return [...common, ...nativeKeys.map(key => field('native.' + key, labels[key] ?? key, nativeParameters[key]))];
    }, [props.model, props.model.defaults, props.kind, text]);
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [resetKey, setResetKey] = useState(0);
    const commonKeys = new Set(["size", "aspectRatio", "quality", "durationSeconds", "voice", "format", "speed", "language"]);
    const advancedFields = fields.filter(field => !commonKeys.has(field.key) || field.unsupported);
    const visibleFields = showAdvanced ? fields : fields.filter(field => commonKeys.has(field.key) && !field.unsupported);
    function displayValue(field: DefaultField): string | number {
        const value = savedValue(field.key);
        return value === undefined ? '' : field.type === 'json' ? JSON.stringify(value) : typeof value === 'boolean' ? String(value) : value as string | number;
    }
    function updateDefault(field: DefaultField, event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) {
        const input = event.target;
        if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement || input instanceof HTMLTextAreaElement))
            return;
        const defaults: Record<string, unknown> = { ...props.model.defaults };
        const native = field.key.startsWith('native.');
        const key = native ? field.key.slice(7) : field.key;
        const target: Record<string, unknown> = native ? { ...props.model.defaults?.nativeParameters } : defaults;
        input.setCustomValidity('');
        if (!input.value.trim())
            delete target[key];
        else {
            try {
                const value = field.type === 'json' ? JSON.parse(input.value) : field.type === 'boolean' ? input.value === 'true' : field.type === 'number' || field.type === 'integer' ? Number(input.value) : input.value;
                if (field.type === 'json' && (!value || typeof value !== 'object'))
                    throw new Error(text("jsonObjectExpected"));
                target[key] = value;
            }
            catch {
                input.setCustomValidity(text("validJsonObjectExpected"));
                input.reportValidity();
                return;
            }
        }
        if (native) {
            if (Object.keys(target).length)
                defaults.nativeParameters = target;
            else
                delete defaults.nativeParameters;
        }
        props.onDefaultsChange(Object.keys(defaults).length ? defaults : undefined);
    }
    function optionLabel(key: string, value: string | number | boolean) {
        if (typeof value === 'boolean')
            return value ? text("turnOn") : text("closeAction");
        if (key === 'durationSeconds')
            return text("durationInSeconds", { value });
        if (key === 'format')
            return String(value).toUpperCase();
        const translations: Record<string, string> = { auto: text("automatic"), low: text("thinkingLow"), medium: text("thinkingMedium"), high: text("thinkingHigh"), standard: text("standardQuality"), hd: text("highDefinition"), opaque: text("opaque"), transparent: text("transparent") };
        return translations[String(value)] ?? value;
    }
    if (!fields.length)
        return null;
    return <section className="capability-parameter-settings">
  <div className="parameter-settings-header"><strong>{text("defaultParameters")}</strong><button type="button" disabled={!props.model.defaults} onClick={() => { props.onDefaultsChange(undefined); setResetKey(value => value + 1); }}>{text("clearDefaultParameters")}</button></div>
  <div className="model-card-grid capability-model-grid">
    {visibleFields.map(field => <label key={field.key} className={"field-line" + (field.multiline ? " wide-field" : "")}>
      <span>{field.label}</span>
      <ParameterControl key={resetKey} field={field} value={displayValue(field)} voiceListId={voiceListId} optionLabel={optionLabel} onChange={event => updateDefault(field, event)}/>
      {field.unsupported && <small>{text("unsupportedParameterHint")}</small>}
    </label>)}
  </div>
  {advancedFields.length > 0 && <button type="button" className="parameter-more" onClick={() => setShowAdvanced(value => !value)}>{showAdvanced ? text("hideAdvancedParameters") : text("moreParameters", { count: advancedFields.length })}</button>}
  <datalist id={voiceListId}>{voices.map(voice => <option key={voice} value={voice}/>)}</datalist>
  <p className="settings-note">{text("parameterPrecedenceHint")}</p>
  {(props.kind === "imageGeneration" || props.kind === "videoGeneration") && <p className="settings-note">{text("parameterCapabilitiesHint")}</p>}
  {props.kind === "textToSpeech" && <p className="settings-note">{text("voiceInstructionsHint")}</p>}
  {props.kind === "speechToText" && <p className="settings-note">{text("speechLanguageHint")}</p>}
  {(props.model.api === "fal-images" || props.model.api === "fal-videos") && <p className="settings-note">{text("falModelHint")}</p>}
  {props.model.api === "google-speech" && <p className="settings-note">{text("geminiAudioHint")}</p>}
    </section>;
}
// Keep incomplete JSON/number edits visible; publishing a valid value must not
// replace the user's input with its serialized form on every keystroke.
function ParameterControl({ field, value, voiceListId, optionLabel, onChange }: {
    field: DefaultField;
    value: string | number;
    voiceListId: string;
    optionLabel: (key: string, value: string | number | boolean) => string | number;
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void;
}) {
  const text = useUiText();
    const [draft, setDraft] = useState(String(value));
    const committed = useRef(String(value));
    useEffect(() => { if (String(value) !== committed.current) {
        committed.current = String(value);
        setDraft(String(value));
    } }, [value]);
    const change = (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        setDraft(event.target.value);
        onChange(event);
        if (event.target.validity.valid) {
            const text = event.target.value;
            committed.current = !text.trim() ? "" : field.type === "json" ? JSON.stringify(JSON.parse(text)) : field.type === "number" || field.type === "integer" ? String(Number(text)) : text;
        }
    };
    const common = { value: draft, "data-default-field": field.key, onChange: change };
    if (field.options)
        return <select {...common}><option value="">{text("useServiceDefault")}</option>{field.options.map(value => <option key={String(value)} value={String(value)}>{optionLabel(field.key, value)}</option>)}</select>;
    if (field.multiline)
        return <textarea {...common} placeholder={field.placeholder} rows={2}/>;
    return <input {...common} type={field.type === "number" || field.type === "integer" ? "number" : "text"} min={field.minimum} max={field.maximum} step={field.type === "integer" ? 1 : field.type === "number" ? "any" : undefined} list={field.key === "voice" ? voiceListId : undefined} placeholder={field.placeholder}/>;
}
