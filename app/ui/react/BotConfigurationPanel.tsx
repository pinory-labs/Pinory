import { useUiText } from "../app/interface-messages";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BotConfiguration, BotConfigurationView } from "../../shared/bots.ts";
import { botApi } from "../app/bot-client.ts";
import { BotRequestAlert } from "./BotRequestAlert.tsx";

export function BotConfigurationPanel({
  projectId,
  id,
  localVaultEnabled,
  refreshBot,
  openModel,
}: {
  projectId: string;
  id: string;
  localVaultEnabled?: boolean;
  refreshBot: () => void;
  openModel?: () => void;
}) {
  const text = useUiText();
  const path = `/${id}`;
  const [details, setDetails] = useState<BotConfigurationView>();
  const [revision, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false),
    [status, setStatus] = useState(""),
    [error, setError] = useState<string | Error>("");
  const refreshRef = useRef(refreshBot);
  useEffect(() => {
    refreshRef.current = refreshBot;
  }, [refreshBot]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    void botApi<BotConfigurationView>(
      projectId,
      path + "/configuration",
      "GET",
      undefined,
      controller.signal,
    )
      .then((current) => {
        if (!controller.signal.aborted) {
          setDetails(current);
          refreshRef.current();
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setLoadError(e instanceof Error ? e.message : text("botConfigurationLoadFailed"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, projectId, revision]);
  const notices = details?.capabilityIssues ?? [];
  const action = async (
    section: string,
    method: string,
    data: object,
    message: string,
  ) => {
    if (busy) return;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      await botApi(projectId, path + "/" + section, method, data);
      setStatus(message);
      reload(value => value + 1);
    } catch (e) {
      setError(e instanceof Error ? e : text("uiOperationFailed"));
    } finally {
      setBusy(false);
    }
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || loading || loadError || details?.sourceProjectIssue || details?.sourceModelIssue) return;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const { configuration, ...links } = await botApi<{
        configuration: BotConfiguration;
        planManagementUrl: string;
        marketManagementUrl: string;
      }>(
        projectId,
        path + "/configuration",
        "POST",
        {},
      );
      setDetails(current => ({ ...configuration, ...links, capabilityIssues: current?.capabilityIssues ?? [], localVaultEnabled: current?.localVaultEnabled }));
      setStatus(text("botConfigurationApplied"));
      refreshBot();
    } catch (e) {
      setError(e instanceof Error ? e : text("botConfigurationApplyFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bot-service-settings">
      <section aria-label={text("activeBotConfiguration")}>
        <h3>{text("activeBotConfiguration")}</h3>
        {loading && <p role="status">{text("botConfigurationLoading")}</p>}
        {loadError && <div className="bot-settings-actions">
          <p role="alert">{loadError}</p>
          <button type="button" onClick={() => reload(value => value + 1)}>{text("retryLabel")}</button>
        </div>}
        {details?.sourceProjectIssue && !loading && !loadError && <p role="alert">{details.sourceProjectIssue}</p>}
        {details?.sourceModelIssue && !loading && !loadError && <div className="bot-settings-hint">
          <p role="alert">{details.sourceModelIssue}</p>
          {openModel && <button type="button" onClick={openModel}>{text("setSourceAgentModel")}</button>}
        </div>}
        {!loading && !loadError && notices.length > 0 && <ul className="bot-settings-hint">
          {notices.map(({ name, reason }) => <li key={`${name}:${reason}`}>{name}：{reason}</li>)}
        </ul>}
        {details && !loading && !loadError && !details.sourceProjectIssue && !details.sourceModelIssue && (
          <p className="bot-settings-hint">
            {details.activeDigest
              ? text("botHostedConfigurationHint")
              : text("botInitialConfigurationHint")}
          </p>
        )}
        {details && !loading && !loadError && <form
          className="bot-settings-actions"
          onSubmit={(event) => void submit(event)}
        >
          <button
            type="submit"
            className="bot-settings-primary"
            disabled={busy || !!details.sourceProjectIssue || !!details.sourceModelIssue || details.state === "retired"}
          >
            {busy ? text("workingApproval") : text("applyBotConfiguration")}
          </button>
        </form>}
      </section>
      {details?.activeDigest && !loading && !loadError && (
        <>
          <details>
            <summary>{text("botMarketplaceAndPlans")}</summary>
            {(localVaultEnabled ?? details.localVaultEnabled) && <p className="bot-credential-warning">{text("botMarketplaceCredentialsHint")}</p>}
            <p>{text("botMarketplaceHint")}</p>
            <div className="bot-settings-actions bot-market-actions">
              {details.marketManagementUrl && (
                <a href={details.marketManagementUrl} target="_blank" rel="noopener noreferrer">{text("manageMarketplaceListing")}</a>
              )}
              {details.planManagementUrl && (
                <a href={details.planManagementUrl} target="_blank" rel="noopener noreferrer">{text("managePlans")}</a>
              )}
            </div>
          </details>
          <details>
            <summary>{text("botServiceManagement")}</summary>
            <label>
              {text("reason")}
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={300}
              />
            </label>
            <button
              type="button"
              disabled={
                busy || details.state !== "live" || reason.trim().length < 4
              }
              onClick={() =>
                void action(
                  "service",
                  "PUT",
                  { action: "pause", reason },
                  text("botPausedNotice"),
                )
              }
            >
              {text("pauseAction")}
            </button>{" "}
            <button
              type="button"
              disabled={
                busy || !!details.sourceProjectIssue || details.state !== "paused" || reason.trim().length < 4
              }
              onClick={() =>
                void action(
                  "service",
                  "PUT",
                  { action: "resume", reason },
                  text("botResumedNotice"),
                )
              }
            >
              {text("resumeAction")}
            </button>
            <p>{text("botRetirementWarning")}</p>
            <label>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {text("confirmBotRetirement")}
            </label>
            <button
              type="button"
              disabled={
                busy ||
                details.state === "retired" ||
                !confirmed ||
                reason.trim().length < 4
              }
              onClick={() =>
                void action(
                  "service",
                  "PUT",
                  { action: "retire", reason, confirmRetirement: true },
                  text("botRetiredNotice"),
                )
              }
            >
              {text("retireBot")}
            </button>
          </details>
        </>
      )}
      {error && <BotRequestAlert error={error} openModel={openModel} />}
      {status && <p role="status">{status}</p>}
    </div>
  );
}
