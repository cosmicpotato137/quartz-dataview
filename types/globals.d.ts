declare module "*.scss" {
  const content: string;
  export default content;
}

/** A browser script bundled at build time and imported as minified IIFE source text. */
declare module "bundle-iife:*" {
  const code: string;
  export default code;
}

/** A browser module bundled at build time and imported as minified ES module source text. */
declare module "bundle-esm:*" {
  const code: string;
  export default code;
}

interface CustomEventMap {
  nav: CustomEvent<{ url: string }>;
  prenav: CustomEvent<undefined>;
  render: CustomEvent<object>;
}

interface Document {
  addEventListener<K extends keyof CustomEventMap>(
    type: K,
    listener: (this: Document, ev: CustomEventMap[K]) => void,
  ): void;
  removeEventListener<K extends keyof CustomEventMap>(
    type: K,
    listener: (this: Document, ev: CustomEventMap[K]) => void,
  ): void;
}

interface Window {
  addCleanup?(fn: (...args: unknown[]) => void): void;
}
