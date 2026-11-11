import { createRoot } from "react-dom/client";
import Tasks from "./Tasks";
import "./styles.css";
const root = createRoot(document.getElementById("app")!);
root.render(<Tasks />);
window.addEventListener("pagehide", () => root.unmount(), { once: true });
