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
    const voiceListId = useId();
    const voices = speechParameterRules(props.model.api).voice?.voices ?? [];
    const labels: Record<string, string> = {
        model: "图片工具模型 ID", input_fidelity: "参考图保真度", moderation: "内容审核级别", watermark: "水印", watermark_enabled: "水印", prompt_extend: "自动扩写提示词", camera_fixed: "固定镜头", return_last_frame: "返回尾帧",
        size: '尺寸 / 分辨率', aspectRatio: '画面比例', durationSeconds: '时长（秒）', quality: '图片质量', format: '图片格式',
        background: '背景', outputCompression: '输出压缩率（0–100）', seed: '随机种子', negativePrompt: '负面提示词',
        audio: '生成音频', count: '图片数量', creativity: '创意程度', upscale: '生成后放大（另计费用）',
        num_inference_steps: '推理步数', guidance_scale: '引导强度', enable_safety_checker: '安全检查', enable_prompt_expansion: '提示词扩写',
        expand_prompt: '提示词扩写', enable_web_search: '联网搜索', limit_generations: '限制生成数量', sync_mode: '同步输出',
        safety_tolerance: '安全容忍度', rendering_speed: '渲染速度', style: '风格', thinking_level: '思考程度', system_prompt: '系统提示词',
        acceleration: '加速模式', colors: '颜色列表（JSON）', background_color: '背景颜色（JSON）', image_style_references: '风格参考（JSON）',
        styles: 'Krea 训练风格列表（JSON）', moodboards: 'Krea 情绪板列表（JSON）'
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
            placeholder: type === 'json' ? '填写 JSON 数组或对象；留空清除' : '留空使用默认值' };
    }
    const fields = useMemo<DefaultField[]>(() => {
        if (props.kind === 'embedding')
            return [];
        if (props.kind === 'textToSpeech' || props.kind === 'speechToText') {
            const rules = speechParameterRules(props.model.api);
            const keys = [...new Set([...Object.keys(rules), ...Object.keys(props.model.defaults ?? {})])].filter(key => key !== 'nativeParameters');
            return keys.map(key => ({ ...field(key, rules[key]?.label ?? labels[key] ?? key, rules[key]), placeholder: rules[key]?.defaultValue ? '默认：' + rules[key].defaultValue : '留空使用默认值' }));
        }
        const { parameters, nativeParameters } = resolveMediaCapabilities(props.model);
        const keys = [...new Set([...Object.keys(parameters), ...Object.keys(props.model.defaults ?? {})])].filter(key => key !== 'nativeParameters');
        const common = keys.filter(key => parameters[key as GenerationParameter] || savedValue(key) !== undefined)
            .map(key => field(key, labels[key] ?? key, parameters[key as GenerationParameter] || undefined));
        const nativeKeys = [...new Set([...Object.keys(nativeParameters), ...Object.keys(props.model.defaults?.nativeParameters ?? {})])];
        return [...common, ...nativeKeys.map(key => field('native.' + key, labels[key] ?? key, nativeParameters[key]))];
    }, [props.model, props.model.defaults, props.kind]);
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
                    throw new Error('请填写 JSON 数组或对象');
                target[key] = value;
            }
            catch {
                input.setCustomValidity('请填写有效的 JSON 数组或对象');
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
            return value ? '开启' : '关闭';
        if (key === 'durationSeconds')
            return value + ' 秒';
        if (key === 'format')
            return String(value).toUpperCase();
        const translations: Record<string, string> = { auto: '自动', low: '低', medium: '中', high: '高', standard: '标准', hd: '高清', opaque: '不透明', transparent: '透明' };
        return translations[String(value)] ?? value;
    }
    if (!fields.length)
        return null;
    return <section className="capability-parameter-settings">
  <div className="parameter-settings-header"><strong>默认参数</strong><button type="button" disabled={!props.model.defaults} onClick={() => { props.onDefaultsChange(undefined); setResetKey(value => value + 1); }}>清空默认参数</button></div>
  <div className="model-card-grid capability-model-grid">
    {visibleFields.map(field => <label key={field.key} className={"field-line" + (field.multiline ? " wide-field" : "")}>
      <span>{field.label}</span>
      <ParameterControl key={resetKey} field={field} value={displayValue(field)} voiceListId={voiceListId} optionLabel={optionLabel} onChange={event => updateDefault(field, event)}/>
      {field.unsupported && <small>当前模型不支持此参数，生成时会忽略；可清空已保存的设置。</small>}
    </label>)}
  </div>
  {advancedFields.length > 0 && <button type="button" className="parameter-more" onClick={() => setShowAdvanced(value => !value)}>{showAdvanced ? "收起高级参数" : "更多参数（" + advancedFields.length + "）"}</button>}
  <datalist id={voiceListId}>{voices.map(voice => <option key={voice} value={voice}/>)}</datalist>
  <p className="settings-note">本次会话指定的参数优先；未设置时使用模型或服务默认值。</p>
  {(props.kind === "imageGeneration" || props.kind === "videoGeneration") && <p className="settings-note">参数按当前协议和模型能力显示；适配结果会返回说明。</p>}
  {props.kind === "textToSpeech" && <p className="settings-note">可填写自定义音色 ID；配音指令只会发送给支持它的协议。</p>}
  {props.kind === "speechToText" && <p className="settings-note">识别语言留空时自动识别。</p>}
  {(props.model.api === "fal-images" || props.model.api === "fal-videos") && <p className="settings-note">FAL 模型 ID 使用完整接口路径或视频系列 ID，可点击“拉取”选择。</p>}
  {props.model.api === "google-speech" && <p className="settings-note">Gemini 原生音频保存为 WAV 或 PCM。</p>}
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
        return <select {...common}><option value="">跟随服务默认设置</option>{field.options.map(value => <option key={String(value)} value={String(value)}>{optionLabel(field.key, value)}</option>)}</select>;
    if (field.multiline)
        return <textarea {...common} placeholder={field.placeholder} rows={2}/>;
    return <input {...common} type={field.type === "number" || field.type === "integer" ? "number" : "text"} min={field.minimum} max={field.maximum} step={field.type === "integer" ? 1 : field.type === "number" ? "any" : undefined} list={field.key === "voice" ? voiceListId : undefined} placeholder={field.placeholder}/>;
}
