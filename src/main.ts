import { mount } from "svelte";
import "./app.css";
import App from "./app/App.svelte";
import { start } from "./app/actions.svelte.ts";
import { installGlobalCapture } from "./app/capture.ts";
import { crashEngineForTests } from "./app/engine.ts";

installGlobalCapture();
mount(App, { target: document.getElementById("app")! });
void start();

// Fault injection for e2e tests only; compiled out of the release build.
if (import.meta.env.MODE === "e2e") {
  (window as unknown as Record<string, unknown>).__paperjam = { crashEngine: crashEngineForTests };
}
