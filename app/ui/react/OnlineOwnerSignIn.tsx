import { useRef, useState } from "react";
import { BrandMark } from "./BrandMark";
import { useUiText, type InterfaceMessage } from "../app/interface-messages";

export function onlineSignInMessage(result: string | null): InterfaceMessage | undefined {
  switch (result) {
    case "denied": return "onlineCancelled";
    case "expired": return "onlineExpired";
    case "changed": return "onlineChanged";
    case "failed": return "onlineFailed";
  }
}

export function OnlineOwnerSignIn({ url }: { url: string }) {
  const text = useUiText();
  const starting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function signIn() {
    if (starting.current) return;
    starting.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, {
        method: "POST", cache: "no-store", signal: AbortSignal.timeout(15_000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? text("onlineUnavailable"));
      const form = document.createElement("form");
      form.action = result.action;
      form.method = "post";
      form.hidden = true;
      for (const name of ["state", "userCode"] as const) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = result[name];
        form.append(input);
      }
      document.body.append(form);
      // A browser POST supplies the original Pinory origin without a return URL parameter.
      form.submit();
    } catch (e) {
      setError(e instanceof Error ? e.message : text("onlineUnavailable"));
    } finally {
      starting.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <button className="auth-online-button" type="button" onClick={() => void signIn()} disabled={busy}>
        <BrandMark size={20} />
        {text(busy ? "authRedirect" : "onlineSignIn")}
      </button>
      {error && <p className="auth-error" role="alert">{error}</p>}
    </>
  );
}
