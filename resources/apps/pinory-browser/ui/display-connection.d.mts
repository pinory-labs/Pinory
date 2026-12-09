type Client = { disconnect(): void; addEventListener(name: string, listener: () => void): void; [key: string]: any };
export class BrowserDisplayConnection {
  constructor(options: {
    target(): HTMLElement | undefined;
    ticket(): Promise<string>;
    url(ticket: string): string;
    load(): Promise<new (target: HTMLElement, url: string, options: { shared: boolean }) => Client>;
    ready(client: Client): void;
    error(message: string, code?: "displayConnectTimeout" | "displayDisconnected" | "displayReconnecting"): void;
  });
  client?: Client;
  reset(): void;
  connect(ticket?: string): Promise<void>;
  ensure(): Promise<void> | undefined;
  dispose(): void;
}
