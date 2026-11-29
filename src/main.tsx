import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

/*
 * The only service worker this app registers is /push-sw.js (Web Push
 * notifications only — no fetch handler, no cache, never serves the app).
 * An inline script in index.html removes every other worker/cache left by
 * older builds so a stale "connection settings" / previous-app screen can
 * never be served in front of the login page.
 */
