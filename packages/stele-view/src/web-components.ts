/** Browser entry point. The server-side entry points never evaluate HTMLElement. */
export abstract class WebComponent extends HTMLElement {
  private lifetime: AbortController | undefined;
  protected readonly root = this.attachShadow({ mode: "open" });

  static define(
    this: CustomElementConstructor,
    name: string,
    registry: CustomElementRegistry = customElements,
  ) {
    const existing = registry.get(name);
    if (!existing) registry.define(name, this);
    else if (existing !== this) throw new Error("Another element owns " + name);
  }

  connectedCallback() {
    this.lifetime?.abort();
    this.lifetime = new AbortController();
    this.update();
    this.connected(this.lifetime.signal);
  }

  disconnectedCallback() {
    this.lifetime?.abort();
    this.lifetime = undefined;
    this.disconnected();
  }

  attributeChangedCallback(
    _name: string,
    oldValue: string | null,
    newValue: string | null,
  ) {
    if (this.lifetime && oldValue !== newValue) this.update();
  }

  protected connected(_signal: AbortSignal) {}
  protected disconnected() {}
  protected abstract render(): Node | string;
  protected update() {
    this.root.replaceChildren(this.render());
  }

  protected emit<T>(name: string, detail: T) {
    return this.dispatchEvent(
      new CustomEvent<T>(name, { detail, bubbles: true, composed: true }),
    );
  }
}
