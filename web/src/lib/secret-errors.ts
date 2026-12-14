import { isApiError } from "../api/client";
import { s } from "../strings";

/**
 * The error of a secret change in the console's language where the code has a
 * wording of its own, otherwise the error as it came.
 */
export function secretError(error: unknown): unknown {
  if (!isApiError(error)) return error;
  const text = s.settings.secrets.errors[error.code];
  return text ? new Error(text) : error;
}

/** The settings (such as LCM_SECURITY_TOKEN_SECRET) a protected secret is named by. */
export function protectedSettings(by: readonly string[]): string {
  return by.join(s.punct.list);
}
