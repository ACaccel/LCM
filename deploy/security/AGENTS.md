# Security component

Root-side files of the optional security component, embedded through `deploy/deploy.go` and installed by `lcm host apply`. Root rules in [`../../AGENTS.md`](../../AGENTS.md) apply. Operator docs: [`docs/host-components.md`](../../docs/host-components.md#security-component) (installation) and [`docs/security.md`](../../docs/security.md) (behavior); the helper protocol is [`README.md`](README.md).

| File | Role |
|---|---|
| `install.py` | Root installer: reads its input as JSON on stdin, records every change in a reversible transaction |
| `runtime.py` | Collector and its reports (auditd, AIDE, Nginx observation), runs as the `workstation-security` account |
| `helper.py` | Fixed JSON RPC helper LCM calls with `sudo -n` |
| `sudoers` | The helper's sudoers rule |
| `test_*.py` | `unittest` fixtures with a fake root and fake commands |

## Rules

- Python 3 standard library only; every entry point runs with `python3 -I`.
- Every host change goes through a transaction that can be reverted; a failed step undoes the transaction.
- Paths are checked before use: no symbolic links, and every ancestor root-owned and not writable by group or others (`Host.trusted`). Root never follows a path the collector controls.
- The helper accepts only its fixed operations; it never offers a shell, arbitrary file access, service names, destination URLs or baseline acceptance.
- Tests never touch the real system: `make security-check` (`python3 -I -m unittest discover -s deploy/security -t deploy/security -p 'test_*.py'`).
- `test_ingress_contract.py` checks the Nginx files against the golden sites of `internal/ingress/testdata`; change both sides together.
