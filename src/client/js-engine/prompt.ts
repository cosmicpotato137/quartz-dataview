/**
 * `engine.prompt`: small modals (buttons, text input, suggester) for JS Engine scripts that ask
 * the visitor something.
 *
 * Compatible with the JS Engine Obsidian plugin's prompt API; written for quartz-dataview.
 */

export interface ModalPromptOptions {
  title: string;
  classes?: string[];
  content?: string;
}

export interface ButtonPromptOptions<T> extends ModalPromptOptions {
  buttons: { label: string; value: T; variant?: string }[];
}

export interface InputPromptOptions extends ModalPromptOptions {
  placeholder?: string;
  initialValue?: string;
}

export interface NumberInputPromptOptions extends ModalPromptOptions {
  placeholder?: string;
  initialValue?: number;
}

export interface SuggesterPromptOptions<T> {
  placeholder?: string;
  options: { value: T; label: string }[];
}

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: Node) => {
  const element = document.createElement(tag);
  element.className = cls;
  parent?.appendChild(element);
  return element;
};

/** Open a modal; `build` fills it and calls `done` with the result. Closing resolves `undefined`. */
function openModal<T>(
  options: { title?: string; classes?: string[]; content?: string },
  build: (body: HTMLElement, done: (value: T | undefined) => void) => void,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const backdrop = create("div", "js-engine-modal-container", document.body);
    const modal = create(
      "div",
      ["js-engine-modal", ...(options.classes ?? [])].join(" "),
      backdrop,
    );
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const close = create("button", "js-engine-modal-close", modal);
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.textContent = "×";
    if (options.title) create("h3", "js-engine-modal-title", modal).textContent = options.title;
    if (options.content)
      create("p", "js-engine-modal-content", modal).textContent = options.content;
    const body = create("div", "js-engine-modal-body", modal);

    let finished = false;
    const done = (value: T | undefined) => {
      if (finished) return;
      finished = true;
      document.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      resolve(value);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(undefined);
      }
    };
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", () => done(undefined));
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) done(undefined);
    });
    build(body, done);
    (modal.querySelector<HTMLElement>("input, textarea, button.mod-cta") ?? close).focus();
  });
}

function buttonRow<T>(
  parent: HTMLElement,
  buttons: { label: string; value: T; variant?: string }[],
  done: (value: T) => void,
) {
  const row = create("div", "js-engine-modal-buttons", parent);
  for (const b of buttons) {
    const button = create("button", b.variant === "primary" ? "mod-cta" : "", row);
    button.type = "button";
    if (b.variant === "destructive") button.classList.add("mod-warning");
    button.textContent = b.label;
    button.addEventListener("click", () => done(b.value));
  }
}

export class PromptAPI {
  button<T>(options: ButtonPromptOptions<T>): Promise<T | undefined> {
    return openModal<T>(options, (body, done) => buttonRow(body, options.buttons, done));
  }

  async confirm(options: ModalPromptOptions): Promise<boolean> {
    return (
      (await this.button<boolean>({
        ...options,
        buttons: [
          { label: "Confirm", value: true, variant: "primary" },
          { label: "Cancel", value: false },
        ],
      })) ?? false
    );
  }

  yesNo(options: ModalPromptOptions): Promise<boolean | undefined> {
    return this.button<boolean>({
      ...options,
      buttons: [
        { label: "Yes", value: true, variant: "primary" },
        { label: "No", value: false },
      ],
    });
  }

  private input<T>(
    options: ModalPromptOptions & { placeholder?: string },
    kind: "text" | "textarea" | "number",
    initial: string,
    convert: (raw: string) => T | undefined,
  ): Promise<T | undefined> {
    return openModal<T>(options, (body, done) => {
      const field =
        kind === "textarea"
          ? create("textarea", "js-engine-modal-input", body)
          : create("input", "js-engine-modal-input", body);
      if (field instanceof HTMLInputElement) field.type = kind;
      field.value = initial;
      if (options.placeholder) field.placeholder = options.placeholder;
      const submit = () => done(convert(field.value));
      field.addEventListener("keydown", (e) => {
        const key = e as KeyboardEvent;
        if (key.key === "Enter" && (kind !== "textarea" || key.ctrlKey || key.metaKey)) submit();
      });
      buttonRow(
        body,
        [
          { label: "Submit", value: "submit", variant: "primary" },
          { label: "Cancel", value: "cancel" },
        ],
        (action) => (action === "submit" ? submit() : done(undefined)),
      );
    });
  }

  text(options: InputPromptOptions): Promise<string | undefined> {
    return this.input(options, "text", options.initialValue ?? "", (v) => v);
  }

  textarea(options: InputPromptOptions): Promise<string | undefined> {
    return this.input(options, "textarea", options.initialValue ?? "", (v) => v);
  }

  number(options: NumberInputPromptOptions): Promise<number | undefined> {
    return this.input(options, "number", String(options.initialValue ?? 0), (v) => {
      const n = Number.parseFloat(v);
      return Number.isFinite(n) ? n : undefined;
    });
  }

  suggester<T>(options: SuggesterPromptOptions<T>): Promise<T | undefined> {
    return openModal<T>({ classes: ["js-engine-suggester"] }, (body, done) => {
      const input = create("input", "js-engine-modal-input", body);
      input.type = "text";
      if (options.placeholder) input.placeholder = options.placeholder;
      const list = create("ul", "js-engine-suggestions", body);
      let shown: { value: T; label: string }[] = [];
      const draw = () => {
        const query = input.value.toLocaleLowerCase();
        shown = options.options.filter((o) => o.label.toLocaleLowerCase().includes(query));
        list.replaceChildren();
        for (const option of shown) {
          const item = create("li", "js-engine-suggestion", list);
          item.textContent = option.label;
          item.tabIndex = 0;
          item.addEventListener("click", () => done(option.value));
          item.addEventListener("keydown", (e) => {
            if (e.key === "Enter") done(option.value);
          });
        }
      };
      input.addEventListener("input", draw);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && shown[0]) done(shown[0].value);
      });
      draw();
    });
  }
}
