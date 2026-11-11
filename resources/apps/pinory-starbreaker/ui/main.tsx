import { createRoot } from "react-dom/client";
import Game from "./Game";
import "./style.css";
const root = createRoot(document.getElementById("app")!);
root.render(<Game />);
window.addEventListener("pagehide", () => root.unmount(), { once: true });
