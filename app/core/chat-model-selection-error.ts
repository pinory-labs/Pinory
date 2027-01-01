export class ChatModelSelectionError extends Error {
  constructor(reason: "credentials" | "unavailable" | "unselected", model?: string) {
    super(reason === "credentials"
      ? `模型未配置可用的凭据：${model}。请检查当前项目的模型配置，或选择其他模型。`
      : reason === "unavailable" ? `模型不可用：${model}。请在当前项目选择其他模型。`
        : "没有可用的模型。请在当前项目检查模型配置。");
  }
}
