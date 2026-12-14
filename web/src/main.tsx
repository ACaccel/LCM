import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/base.css";
import "./styles/ui.css";
import "./styles/layout.css";
import "./styles/pages.css";
import "./styles/home.css";
import "./styles/resources.css";
import "./styles/chart.css";
import "./styles/automation.css";
import { App } from "./app";
import { htmlLang } from "./i18n/locale";

document.documentElement.lang = htmlLang;

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
