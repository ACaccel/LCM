/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Clone URL of the repository the console is built from; set by make. */
  readonly VITE_LCM_REPOSITORY?: string;
}
