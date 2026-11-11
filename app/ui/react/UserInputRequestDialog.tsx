import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { PendingUserInput } from "../../shared/user-input";
import { DialogFrame } from "./DialogFrame";
import "./user-input-dialog.css";

export type UserInputRequestDialogProps = {
  request: PendingUserInput;
  busy: boolean;
  error: string;
  onSubmit: (values: Record<string, string>) => void;
  onCancel: () => void;
};

export function UserInputRequestDialog({ request, busy, error, onSubmit, onCancel }: UserInputRequestDialogProps) {
  const firstInput = useRef<HTMLInputElement>(null);
  const [values, setValues] = useState<Record<string, string>>({});

  useLayoutEffect(() => {
    firstInput.current?.focus();
  }, [request.id]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const result = { ...values };
    setValues({});
    onSubmit(result);
  };

  return <DialogFrame title={request.title} subtitle={request.extensionId} panelClass="user-input-dialog" onClose={onCancel}
    footer={<>
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
      <button type="submit" form="extension-user-input" className="primary" disabled={busy}>{busy ? "提交中…" : "继续"}</button>
    </>}>
    <form id="extension-user-input" autoComplete="off" onSubmit={submit}>
      {request.message && <p>{request.message}</p>}
      <p className="input-hint">当前操作正在等待你填写。输入内容仅交给发起请求的扩展，不会作为聊天消息发送。</p>
      {request.fields.map((field, index) => <label key={field.id}>
        {field.label}
        <input
          ref={index === 0 ? firstInput : undefined}
          name={field.id}
          value={values[field.id] ?? ""}
          type={field.type || "text"}
          required={field.required}
          maxLength={field.maxLength}
          disabled={busy}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={event => {
            const value = event.currentTarget.value;
            setValues(current => ({ ...current, [field.id]: value }));
          }}
        />
      </label>)}
      {error && <p role="alert">{error}</p>}
    </form>
  </DialogFrame>;
}
