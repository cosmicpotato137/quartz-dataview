import { createHash } from "node:crypto";
import loaderSource from "bundle-iife:../client/loader.ts";
import runtimeSource from "bundle-esm:../client/runtime.ts";
import styles from "../styles/dataview.scss";
import { STATIC_DIR } from "../shared/types";

/** The browser runtime, content-hashed so browsers can cache it forever. */
export const RUNTIME_SOURCE = runtimeSource;
export const RUNTIME_FILE = `${STATIC_DIR}/runtime-${createHash("sha256")
  .update(runtimeSource)
  .digest("hex")
  .slice(0, 12)}.js`;

export const LOADER_SOURCE = loaderSource;
export const STYLES = styles;
