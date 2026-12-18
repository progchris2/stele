import "./style.css";
import { WebComponent } from "stele-view/web-components";

class NoteCount extends WebComponent {
  static readonly observedAttributes = ["limit"];

  protected override connected(signal: AbortSignal) {
    this.input?.addEventListener("input", this.onInput.bind(this), { signal });
  }

  private get input() {
    return document.getElementById(
      this.getAttribute("for") ?? "",
    ) as HTMLInputElement | null;
  }

  private onInput() {
    this.update();
    this.emit("count-change", this.input?.value.length ?? 0);
  }

  protected render() {
    const output = document.createElement("output");
    output.textContent =
      (this.input?.value.length ?? 0) + " / " + this.getAttribute("limit");
    return output;
  }
}
NoteCount.define("note-count");
