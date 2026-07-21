import { createApp } from "vue";
import App from "./App.vue";
import { applyDocumentTheme, readThemePreference } from "./app/theme-preference";
import "./styles.css";

applyDocumentTheme(readThemePreference());
createApp(App).mount("#app");
