import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s } from "../../strings";
import { jsonResponse } from "../resource/test-fixtures";
import { ChangePasswordDialog } from "./password";
import { SelfBackupsCard, restoreCommand } from "./self-backups";
import { SessionsCard } from "./sessions";
import { ago, serve, show } from "./test-helpers";

afterEach(() => vi.unstubAllGlobals());

const session = (over: object) => ({ id: 1, createdAt: ago(3_600_000), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), current: false, ...over });

describe("change password", () => {
  async function fill(user: ReturnType<typeof userEvent.setup>, current: string, next: string, again: string) {
    await user.type(screen.getByLabelText(s.settings.password.current), current);
    await user.type(screen.getByLabelText(s.settings.password.next), next);
    await user.type(screen.getByLabelText(s.settings.password.again), again);
  }
  const submit = () => screen.getByRole("button", { name: s.settings.password.submit }) as HTMLButtonElement;

  it("needs the current password and the new one twice, long enough, before it can be sent", async () => {
    const calls = serve({});
    const user = userEvent.setup();
    show(<ChangePasswordDialog onClose={() => {}} />);
    expect(submit().disabled).toBe(true);
    await fill(user, "old password", "short", "short");
    expect(screen.getByText(s.settings.password.tooShort(8))).toBeTruthy();
    expect(submit().disabled).toBe(true);
    await user.clear(screen.getByLabelText(s.settings.password.next));
    await user.type(screen.getByLabelText(s.settings.password.next), "a brand new password");
    expect(screen.getByText(s.settings.password.mismatch)).toBeTruthy();
    expect(submit().disabled).toBe(true);
    await user.clear(screen.getByLabelText(s.settings.password.again));
    await user.type(screen.getByLabelText(s.settings.password.again), "a brand new password");
    expect(submit().disabled).toBe(false);
    expect(calls).toEqual([]);
  });

  it("sends the change, says every other session was signed out and closes", async () => {
    const calls = serve({});
    const onClose = vi.fn();
    const user = userEvent.setup();
    show(<ChangePasswordDialog onClose={onClose} />);
    await fill(user, "old password", "a brand new password", "a brand new password");
    await user.click(submit());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls).toEqual([{ method: "POST", path: "/api/v1/auth/password", body: { currentPassword: "old password", newPassword: "a brand new password" } }]);
    expect(await screen.findByText(s.settings.password.done)).toBeTruthy();
  });

  it("keeps the dialog open and shows the server's refusal", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ error: { code: "validation_failed", message: "the current password is wrong", details: { field: "currentPassword" } } }, 422));
    const onClose = vi.fn();
    const user = userEvent.setup();
    show(<ChangePasswordDialog onClose={onClose} />);
    await fill(user, "wrong password", "a brand new password", "a brand new password");
    await user.click(submit());
    expect(await screen.findByText(/the current password is wrong/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("sessions", () => {
  it("lists the sessions with this browser marked and offers to end only the others", async () => {
    serve({ "/api/v1/auth/sessions": [session({ id: 2, current: true }), session({ id: 1, createdAt: ago(86_400_000 * 2) })] });
    show(<SessionsCard />);
    const table = await screen.findByRole("table", { name: s.settings.sessions.title });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(s.settings.sessions.current)).toBeTruthy();
    expect(within(rows[0]!).queryByRole("button")).toBeNull();
    expect(within(rows[1]!).getByRole("button")).toBeTruthy();
    expect((screen.getByRole("button", { name: s.settings.sessions.revokeOthers }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("ends one session only after a confirmation", async () => {
    const calls = serve({ "/api/v1/auth/sessions": [session({ id: 2, current: true }), session({ id: 7 })] });
    const user = userEvent.setup();
    show(<SessionsCard />);
    const table = await screen.findByRole("table");
    await user.click(within(table).getByRole("button"));
    expect(calls).toEqual([]);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: s.settings.sessions.revoke }));
    await waitFor(() => expect(calls).toEqual([{ method: "DELETE", path: "/api/v1/auth/sessions/7" }]));
  });

  it("ends every other session after a confirmation that counts them", async () => {
    const calls = serve({ "/api/v1/auth/sessions": [session({ id: 2, current: true }), session({ id: 7 }), session({ id: 8 })] });
    const user = userEvent.setup();
    show(<SessionsCard />);
    await user.click(await screen.findByRole("button", { name: s.settings.sessions.revokeOthers }));
    expect(calls).toEqual([]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(s.settings.sessions.revokeOthersBody(2))).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: s.settings.sessions.revokeOthers }));
    await waitFor(() => expect(calls).toEqual([{ method: "POST", path: "/api/v1/auth/revoke-other-sessions" }]));
  });

  it("has nothing to end when this is the only session", async () => {
    serve({ "/api/v1/auth/sessions": [session({ id: 2, current: true })] });
    show(<SessionsCard />);
    const button = (await screen.findByRole("button", { name: s.settings.sessions.revokeOthers })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});

const backup = (over: object) => ({
  id: 1, resource: "lcm", kind: "self", backupId: "20261103T030000Z-0a1b2c3d", startedAt: ago(3_600_000), finishedAt: ago(3_590_000), outcome: "succeeded",
  size: 8192, sources: [], manifestSha256: "b".repeat(64), skipped: 0, actor: { kind: "system", id: "lcm", name: "lcm" }, runId: "", error: "",
  prunedAt: null, restorable: false, ...over,
});

describe("self backups", () => {
  it("shows the directory in use, the reason a backup failed and the restore command with the right paths", async () => {
    serve({}, {
      "/api/v1/self-backups": {
        enabled: true, dir: "/mnt/backup/lcm", dataDir: "/var/lib/lcm", policies: [{ name: "lcm-backup", paused: false }],
        items: [
          backup({ id: 3, backupId: "", outcome: "failed", error: "backup directory: /mnt/backup/lcm does not exist; mount or create it" }),
          backup({ id: 2, backupId: "20261102T030000Z-0a1b2c3d" }),
          backup({ id: 1, backupId: "20261101T030000Z-0a1b2c3d" }),
        ],
      },
    });
    show(<SelfBackupsCard />);
    const table = await screen.findByRole("table", { name: s.settings.selfBackup.title });
    expect(within(table).getByText(/does not exist; mount or create it/)).toBeTruthy();
    expect(screen.getByText("/mnt/backup/lcm")).toBeTruthy();
    expect(screen.queryByText(s.settings.selfBackup.sameDiskHelp)).toBeNull();
    // The restore hint names the newest backup that exists and where the backups are.
    expect(screen.getByText(s.settings.selfBackup.restoreHelp)).toBeTruthy();
    const command = "sudo systemctl stop lcm.service && sudo -u lcm /usr/local/bin/lcm admin restore --data-dir /var/lib/lcm --self-backup-dir /mnt/backup/lcm 20261102T030000Z-0a1b2c3d";
    expect(screen.getAllByText(command).length).toBeGreaterThan(0);
  });

  it("leaves out the backup directory when it is the default one and says it shares the disk", async () => {
    serve({}, { "/api/v1/self-backups": { enabled: true, dir: "/var/lib/lcm/backups", dataDir: "/var/lib/lcm", policies: [{ name: "lcm-backup", paused: false }], items: [backup({})] } });
    show(<SelfBackupsCard />);
    expect(await screen.findByText(s.settings.selfBackup.sameDiskHelp)).toBeTruthy();
    expect(screen.getAllByText(/lcm admin restore --data-dir \/var\/lib\/lcm 20261103T030000Z-0a1b2c3d$/).length).toBeGreaterThan(0);
  });

  it("quotes paths that need it", () => {
    expect(restoreCommand("x", "/srv/my lcm", "/mnt/it's")).toContain("--data-dir '/srv/my lcm' --self-backup-dir '/mnt/it'\\''s' x");
  });

  it("says the backups are off", async () => {
    serve({}, { "/api/v1/self-backups": { enabled: false, dir: "", dataDir: "", policies: [], items: [] } });
    show(<SelfBackupsCard />);
    expect(await screen.findByText(s.settings.selfBackup.off)).toBeTruthy();
    expect(screen.queryByText(s.settings.selfBackup.restoreTitle)).toBeNull();
  });

  it("names the policy that takes the backups with a link", async () => {
    serve({}, { "/api/v1/self-backups": { enabled: true, dir: "/var/lib/lcm/backups", dataDir: "/var/lib/lcm", policies: [{ name: "lcm-backup", paused: false }], items: [backup({})] } });
    show(<SelfBackupsCard />);
    const link = await screen.findByRole("link", { name: "lcm-backup" });
    expect(link.getAttribute("href")).toBe("/automation/policies/lcm-backup");
    expect(screen.queryByText(s.settings.selfBackup.policyNone)).toBeNull();
    expect(screen.queryByText(s.settings.selfBackup.policyPausedHint)).toBeNull();
  });

  it("says a paused backup policy takes no backup", async () => {
    serve({}, { "/api/v1/self-backups": { enabled: true, dir: "/var/lib/lcm/backups", dataDir: "/var/lib/lcm", policies: [{ name: "lcm-backup", paused: true }], items: [backup({})] } });
    show(<SelfBackupsCard />);
    expect(await screen.findByText(s.settings.selfBackup.policyPaused)).toBeTruthy();
    expect(screen.getByText(s.settings.selfBackup.policyPausedHint)).toBeTruthy();
  });

  it("says that no deployed policy takes backups", async () => {
    serve({}, { "/api/v1/self-backups": { enabled: true, dir: "/var/lib/lcm/backups", dataDir: "/var/lib/lcm", policies: [], items: [backup({})] } });
    show(<SelfBackupsCard />);
    expect(await screen.findByText(s.settings.selfBackup.policyNone)).toBeTruthy();
  });
});
