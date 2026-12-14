import { s } from "../../strings";
import { Notifications } from "../security/notifications";

/**
 * Where LCM sends notifications: the security incident notifications with
 * their settings and test, and the notifications that policies send
 * themselves. The settings are global, so they live here and not in the
 * security area.
 */
export function NotificationsPanel() {
  return (
    <div className="stack">
      <p className="muted">{s.settings.notifications.about}</p>
      <Notifications />
    </div>
  );
}
