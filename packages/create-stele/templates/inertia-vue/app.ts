import "./style.css";
import { createInertiaApp } from "@inertiajs/vue3";
import type { DefineComponent } from "vue";

const pages = import.meta.glob<DefineComponent>("./pages/*.ts", {
  import: "default",
  eager: true,
});
void createInertiaApp({
  progress: false,
  resolve(name) {
    const page = pages["./pages/" + name + ".ts"];
    if (!page) throw new Error("Missing page " + name);
    return page;
  },
});
