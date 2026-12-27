import { createRoot } from "react-dom/client";
import App from "./App";
import "./derivatives.css";
import "./styles.css";
import "./nexus.css";
import "./venues.css";
import "./research.css";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
