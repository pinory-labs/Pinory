import { createRoot } from "react-dom/client";
import Browser from "../../../resources/apps/pinory-browser/ui/Browser";
import { installBrowserClient } from "../../../resources/apps/pinory-browser/ui/client";

type Client = Parameters<typeof installBrowserClient>[0];
const panel: Pick<Client, "httpUrl" | "withLoading"> = { httpUrl: () => "/panel", withLoading: fn => fn() };
installBrowserClient(panel as Client);
createRoot(document.getElementById("app")!).render(<Browser projectId="latency" />);
