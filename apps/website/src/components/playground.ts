/** Only these three request shapes are executable. The TypeScript pane is read-only. */
class DemoRequest {
  readonly path: string;
  readonly body?: string;

  constructor(key: string, value: string) {
    switch (key) {
      case "hello":
      case "users":
        // URL normalization would resolve a bare "." or ".." outside the selected route.
        if (!value.trim() || value === "." || value === "..") throw new URIError();
        this.path = "/api/" + key + "/" + encodeURIComponent(value);
        break;
      case "validation":
        this.path = "/api/messages";
        this.body = JSON.stringify({ text: value });
        break;
      default:
        throw new Error("Unknown playground example");
    }
  }

  get method() {
    return this.body ? "POST" : "GET";
  }

  send(signal: AbortSignal) {
    return fetch(this.path, {
      method: this.method,
      body: this.body,
      headers: this.body ? { "Content-Type": "application/json" } : {},
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal,
    });
  }

  curl() {
    const url = this.quote(location.origin + this.path);
    if (!this.body) return "curl " + url;
    return "curl " + url + " -H 'Content-Type: application/json' --data-raw " + this.quote(this.body);
  }

  private quote(value: string) {
    return "'" + value.replaceAll("'", "'\\''") + "'";
  }
}

class StelePlayground extends HTMLElement implements EventListenerObject {
  private readonly field = this.querySelector<HTMLInputElement>("#play-value")!;
  private readonly run = this.querySelector<HTMLButtonElement>("#play-run")!;
  private readonly status = this.element("#play-status");
  private readonly body = this.element("#play-response");
  private readonly empty = this.element("#play-empty");
  private readonly warning = this.element("#play-alert");
  private readonly copyResponse = this.querySelector<HTMLButtonElement>('[data-copy="response"]')!;
  private readonly copyCurl = this.querySelector<HTMLButtonElement>('[data-copy="curl"]')!;
  private request?: DemoRequest;
  private pending?: AbortController;
  private noticeTimer?: number;

  private element(selector: string) {
    return this.querySelector<HTMLElement>(selector)!;
  }

  private get demo() {
    return this.querySelector<HTMLInputElement>("[data-demo]:checked")!.dataset;
  }

  connectedCallback() {
    this.addEventListener("change", this);
    this.addEventListener("input", this);
    this.addEventListener("submit", this);
    this.addEventListener("click", this);
    for (const control of this.querySelectorAll("button, input, fieldset")) {
      control.removeAttribute("disabled");
    }
    this.selectDemo();
  }

  disconnectedCallback() {
    this.pending?.abort();
    this.pending = undefined;
    window.clearTimeout(this.noticeTimer);
  }

  handleEvent(event: Event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (event.type === "submit") {
      event.preventDefault();
      void this.send();
    } else if (event.type === "change" && target.matches("[data-demo]")) {
      this.selectDemo();
    } else if (event.type === "input" && target === this.field) {
      this.preview();
    } else if (event.type === "click") {
      const button = target.closest("button");
      if (!button || button.type === "submit") return;
      if (button.matches(".dismiss")) {
        this.querySelector("dialog")!.close();
        return;
      }
      if (button.dataset.copy) {
        void this.copy(button.dataset.copy);
        return;
      }
      const { example, alternate, invalid } = this.demo;
      const preset = button.dataset.preset;
      this.field.value = (preset === "1" ? alternate : preset === "2" ? invalid : example)!;
      this.preview();
    }
  }

  private selectDemo() {
    const demo = this.demo;
    this.field.value = demo.example!;
    this.field.inputMode = demo.demo === "users" ? "numeric" : "text";
    this.element('label[for="play-value"]').textContent = demo.label!;
    this.element('[data-preset="1"]').textContent = demo.alternate!;
    this.element('[data-preset="2"] span').textContent = demo.invalid!;
    this.element(".error-code").textContent = "→ " + demo.error;
    this.element("#play-file").textContent = demo.demo + ".ts";
    for (const item of this.querySelectorAll<HTMLElement>("[data-guide], [data-file]")) {
      item.hidden = (item.dataset.guide ?? item.dataset.file) !== demo.demo;
    }
    this.preview();
  }

  private preview() {
    // Never let an earlier request replace a different demo's result.
    this.pending?.abort();
    this.pending = undefined;
    this.resetOutput();
    this.empty.hidden = false;
    this.run.disabled = false;
    this.field.setCustomValidity("");

    const path = this.element("#play-path");
    const payload = this.element("#play-body");
    try {
      this.request = new DemoRequest(this.demo.demo!, this.field.value);
      this.element("#play-method").textContent = this.request.method;
      path.textContent = this.request.path;
      payload.textContent = this.request.body ?? "";
      payload.hidden = !this.request.body;
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      this.request = undefined;
      path.textContent = this.demo.demo === "users" ? "/api/users/:id" : "/api/hello/:name";
      this.field.setCustomValidity(this.dataset.invalid!);
    }
    this.copyCurl.disabled = !this.request;
  }

  private resetOutput() {
    this.warning.hidden = true;
    this.warning.textContent = "";
    this.body.hidden = true;
    this.body.textContent = "";
    this.status.textContent = "";
    this.status.removeAttribute("data-ok");
    this.element("#play-time").textContent = "";
    this.copyResponse.disabled = true;
  }

  private async send() {
    if (!this.request || this.pending) return;
    const controller = new AbortController();
    this.pending = controller;
    this.run.disabled = true;
    this.resetOutput();
    this.empty.hidden = true;
    this.status.textContent = this.dataset.busy!;
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    const start = performance.now();

    try {
      const response = await this.request.send(controller.signal);
      const type = response.headers.get("content-type") ?? "";
      if (!/^application\/(?:[\w.-]+\+)?json\b/i.test(type)) throw new Error("Expected JSON");
      const data: unknown = await response.json();
      if (this.pending !== controller) return;
      this.status.textContent = (response.status + " " + response.statusText).trim();
      this.status.dataset.ok = String(response.ok);
      this.element("#play-time").textContent = Math.round(performance.now() - start) + " ms";
      this.body.textContent = JSON.stringify(data, null, 2);
      this.body.hidden = false;
      this.copyResponse.disabled = false;
    } catch {
      if (this.pending !== controller) return;
      this.status.textContent = "";
      this.warning.textContent = (controller.signal.aborted ? this.dataset.timeout : this.dataset.failed)!;
      this.warning.hidden = false;
    } finally {
      window.clearTimeout(timeout);
      if (this.pending === controller) {
        this.pending = undefined;
        this.run.disabled = false;
      }
    }
  }

  private async copy(kind: string) {
    const text = kind === "curl" ? this.request?.curl()
      : kind === "source" ? this.element("[data-file]:not([hidden]) code").textContent
      : this.body.textContent;
    if (!text) return;
    const notice = this.element("#play-feedback");
    window.clearTimeout(this.noticeTimer);
    try {
      await navigator.clipboard.writeText(text);
      notice.textContent = this.dataset.copied!;
    } catch {
      notice.textContent = "";
      const dialog = this.querySelector("dialog")!;
      const field = dialog.querySelector("textarea")!;
      field.value = text;
      dialog.showModal();
      field.select();
      return;
    }
    this.noticeTimer = window.setTimeout(() => { notice.textContent = ""; }, 2500);
  }
}

customElements.define("stele-playground", StelePlayground);
