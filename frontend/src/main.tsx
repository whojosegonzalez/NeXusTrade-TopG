import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import "./styles.css";

const container = document.getElementById("root") as HTMLElement;

// Demo mode: dev server only, and only with `?demo` in the URL. A production build replaces
// `import.meta.env.DEV` with `false`, so this branch and its dynamic import are dropped and the
// demo code is never bundled. Nothing else imports from ./demo/.
if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("demo")) {
  void import("./demo/DemoApp.js").then(({ mountDemo }) => {
    mountDemo(container, window.location.search);
  });
} else {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
