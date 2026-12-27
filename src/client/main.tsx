import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/looseleaf.css";
import "./styles/tri-edu-theme.css";
import { App } from "./App";

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
