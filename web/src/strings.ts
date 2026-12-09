/**
 * The UI text in the language this browser uses. All user-visible text lives
 * in the dictionaries under i18n/; this module picks one when the page loads,
 * so changing the language reloads the page.
 */
import type { Strings } from "./i18n/types";
import { zhTW } from "./i18n/zh-TW";

const active: Strings = zhTW;

export const { s, sec, secLabels, coverageSource, msg } = active;
