import "./style.css";
import { createInertiaApp } from "@inertiajs/svelte";
import * as Agenda from "./Agenda.svelte";

void createInertiaApp({
  progress: false,
  resolve(name) {
    if (name !== "Agenda") throw new Error("Missing page " + name);
    return Agenda;
  },
});
