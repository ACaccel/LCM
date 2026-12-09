import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// The UI language is read once when the strings module loads. Component tests
// assert Traditional Chinese text, so pin it before any test file imports them;
// i18n/dictionaries.test.ts covers the English dictionary.
window.localStorage.setItem("lcm.lang", "zh-TW");

afterEach(() => {
  cleanup();
});
