#!/usr/bin/python3
"""Bounded, sanitized security collection and privileged report generation."""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import resource
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

UTC = dt.timezone.utc
MAX_STATE = 8 * 1024 * 1024
MAX_READ = 2 * 1024 * 1024
MAX_LINE = 16384
MAX_QUEUE = 1000
MAX_AGE = 48 * 3600
CATEGORIES = {"accounts", "ssh", "sudoers", "cron", "systemd", "deploy", "nginx", "probe"}
# Location categories the ingress component sets in $lcm_category; LCM stores
# traffic under these, and anything else counts as "other". health is not
# logged at all.
TRAFFIC = {"auth", "api", "upload", "socket", "static", "other"}
SERVICE = re.compile(r"[a-z][a-z0-9-]{0,62}")
CREDENTIAL = re.compile(r"[a-z][a-z0-9-]{0,62}")
MAX_AUDIT_GROUPS = 500
# Queue slots items from the Nginx log may hold at most, and the distinct
# services counted in unfinished traffic windows.
MAX_LOW_QUEUE = 600
MAX_SERVICES = 64
# Answers that a retry cannot change: invalid, conflicting or oversized items.
PERMANENT_REJECTIONS = {400, 409, 413, 422}
# Executables whose audited changes count as LCM's own work: the pinned deploy
# helper (installed by "lcm host apply", root-owned, executed through
# /usr/local/libexec/lcm-deploy by the sudo rule LCM's unit holds). It is
# never the self-deployed /usr/local/bin/lcm. Scripts and generic tools
# (cp, mv, systemctl, systemd itself, python3) are never listed: their
# executable does not say who drove them.
LCM_PROGRAMS = frozenset({"/usr/local/libexec/lcm-deploy-helper"})
# The package manager of the Debian family the component supports. Its
# changes are only described as such: root can run it too, so the origin
# never lowers a tier, and the scripts a package runs stay "other".
PACKAGE_PROGRAMS = frozenset({"/usr/bin/dpkg"})
UNSET_AUID = 4294967295
# The LCM agent's relay on a machine that joined a remote LCM: a Unix
# socket systemd (lcm-agent.socket) creates as root in a root-owned
# directory, reachable by root and this account's group only.
RELAY_SOCKET = "/run/lcm-agent/relay.sock"
RELAY_ENDPOINT = "unix:" + RELAY_SOCKET
RELAY_URL = "http://localhost/api/v1/hooks/security"
# The account that must have created the relay socket.
RELAY_OWNER = 0
# Health keys that report a one-time gap rather than a lasting condition: the
# data is already lost when they fire, and nothing else ever clears them. The
# server treats their events as one-shot (it ends the incident after a quiet
# day), so a gap that has not recurred for GAP_QUIET seconds leaves the status
# without an event of its own.
GAP_KINDS = ("rotation:", "truncate:", "oversize:", "partial:", "parse:", "capacity:", "traffic:")
GAP_QUIET = 600


def stamp(value: float | None = None) -> str:
    return dt.datetime.fromtimestamp(value or time.time(), UTC).isoformat().replace("+00:00", "Z")


def epoch(value: str) -> float:
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def atomic_json(path: Path, value: object, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".security-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            os.fchmod(stream.fileno(), mode)
            json.dump(value, stream, separators=(",", ":"), sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def read_json(path: Path, limit: int = MAX_STATE) -> dict:
    with path.open("rb") as stream:
        content = stream.read(limit + 1)
    if len(content) > limit:
        raise ValueError("JSON input exceeds size limit")
    value = json.loads(content)
    if not isinstance(value, dict):
        raise ValueError("Expected JSON object")
    return value


def trusted_root_path(path: Path) -> None:
    """Privileged helpers never traverse collector-owned or writable directories."""
    current = path
    while current != Path("/"):
        info = current.lstat()
        if stat.S_ISLNK(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError("Untrusted privileged helper path")
        current = current.parent


class RelayConnection(http.client.HTTPConnection):
    """HTTP over the agent relay's Unix socket. The token is sent only after
    the kernel confirmed that RELAY_OWNER created the listening socket, so a
    socket another account bound in its place never receives it."""

    def __init__(self, path: str, timeout: float):
        super().__init__("localhost", timeout=timeout)
        self.socket_path = path

    def connect(self) -> None:
        directory = os.lstat(os.path.dirname(self.socket_path))
        node = os.lstat(self.socket_path)
        if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != RELAY_OWNER or directory.st_mode & 0o022
                or not stat.S_ISSOCK(node.st_mode) or node.st_uid != RELAY_OWNER):
            raise ConnectionError("Relay socket is not the root-owned agent relay")
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM | socket.SOCK_CLOEXEC)
        try:
            sock.settimeout(self.timeout)
            sock.connect(self.socket_path)
            # The credentials of the process that called listen(): systemd.
            _pid, uid, _gid = struct.unpack("iII", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("iII")))
            if uid != RELAY_OWNER:
                raise ConnectionError("Relay peer is not verified")
        except BaseException:
            sock.close()
            raise
        self.sock = sock


class RelayResponse:
    """The part of urllib's response that delivery reads."""

    def __init__(self, connection: RelayConnection, response: http.client.HTTPResponse):
        self.connection = connection
        self.response = response
        self.status = response.status

    def read(self, limit: int) -> bytes:
        return self.response.read(limit)

    def __enter__(self) -> "RelayResponse":
        return self

    def __exit__(self, *exc) -> None:
        self.connection.close()


class RelayOpener:
    """Sends delivery requests to the agent relay like urllib's opener: an
    answer other than 2xx raises HTTPError."""

    def __init__(self, path: str):
        self.path = path

    def open(self, request: urllib.request.Request, timeout: float) -> RelayResponse:
        connection = RelayConnection(self.path, timeout)
        try:
            connection.request(request.get_method(), urllib.parse.urlsplit(request.full_url).path,
                               body=request.data, headers=dict(request.header_items()))
            response = connection.getresponse()
            if not 200 <= response.status < 300:
                raise urllib.error.HTTPError(request.full_url, response.status, response.reason, response.headers, None)
        except BaseException:
            connection.close()
            raise
        return RelayResponse(connection, response)


def protected_root_file(path: Path):
    trusted_root_path(path.parent)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    info = os.fstat(descriptor)
    if info.st_uid != 0 or info.st_nlink != 1 or not stat.S_ISREG(info.st_mode) or info.st_mode & 0o022:
        os.close(descriptor)
        raise ValueError("Unsafe privileged helper file")
    os.fchmod(descriptor, 0o600)
    return os.fdopen(descriptor, "wb")


def collector_status(state_dir: Path) -> dict:
    """Read private status as the collector, never as a privileged file reader."""
    trusted_root_path(state_dir.parent)
    directory = os.open(state_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        info = os.fstat(directory)
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("Unsafe collector state directory")
        descriptor = os.open("status.json", os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if info.st_uid != os.getuid() or info.st_nlink != 1 or not stat.S_ISREG(info.st_mode) or info.st_size > 65536:
                raise ValueError("Unsafe collector status file")
            raw = stream.read(65537)
        if len(raw) > 65536:
            raise ValueError("Oversized collector status file")
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError("Invalid collector status object")
        return sanitized_status(value)
    finally:
        os.close(directory)


def sanitized_status(value: dict) -> dict:
    result = {}
    for key, maximum in (("queued", MAX_QUEUE), ("dropped", 10 ** 12)):
        number = value.get(key)
        result[key] = number if type(number) is int and 0 <= number <= maximum else None
    for key in ("observedAt", "lastDelivery"):
        raw = value.get(key)
        try:
            result[key] = stamp(epoch(raw)) if isinstance(raw, str) and len(raw) <= 40 else None
        except (ValueError, OverflowError, TypeError):
            result[key] = None
    allowed_errors = {"token unavailable or invalid", "ingest unavailable or rejected sanitized event"}
    error = value.get("deliveryError")
    result["deliveryError"] = error if isinstance(error, str) and error in allowed_errors else "unrecognized status" if error else None
    result["health"] = {}
    allowed = {"audit:loss", "audit:backlog", "audit:disabled", "queue:loss", "traffic:late", "traffic:capacity",
               "parse:nginx", "parse:audit-time", "capacity:audit", "capacity:nginx"}
    allowed.update(f"{prefix}:{source}" for prefix in ("input", "rotation", "truncate", "oversize", "partial", "backlog", "read")
                   for source in ("nginx", "audit"))
    allowed.update(f"{prefix}:{source}" for prefix in ("missing", "stale") for source in ("audit-status", "aide-status"))
    health = value.get("health", {})
    if isinstance(health, dict):
        for key in sorted(allowed):
            entry = health.get(key)
            if isinstance(entry, dict) and type(entry.get("problem")) is bool:
                result["health"][key] = {"problem": entry["problem"]}
    return result


UPSTREAM_TIME = re.compile(r"\d+(?:\.\d+)?")


def response_ms(row: dict) -> float:
    """How long the service took to answer, in milliseconds.

    Nginx's request_time of a WebSocket or an event stream is the lifetime of
    the whole connection, so it says nothing about how fast the service
    responded. The upstream header time (summed over retried upstreams and
    internal redirects) measures exactly that; requests Nginx answered itself
    have none and keep their request time.
    """
    tries = UPSTREAM_TIME.findall(str(row.get("upstream_header_time", "")))
    seconds = sum(float(value) for value in tries) if tries else float(row.get("request_time", 0))
    return seconds * 1000


def is_low(row: dict) -> bool:
    """Whether a queued item comes from the Nginx log."""
    return row.get("kind") == "traffic" or row.get("event", {}).get("source") == "nginx"


def syscall_fields(line: str) -> tuple[dict, str | None]:
    """The fields of a SYSCALL record and its rule key.

    comm, exe and other strings the audited process chooses come after the
    numeric fields, so those are read only before " comm="; the key is the
    record's last field, quoted, hex-encoded or (null)."""
    head = line.split(" comm=", 1)[0]
    fields = dict(re.findall(r" ([a-z]+)=([^ \"]+)", head))
    match = re.search(r' key=(?:"([^"]*)"|\(null\)|([0-9A-F]+))$', line)
    key = None
    if match and match.group(1) is not None:
        key = match.group(1)
    elif match and match.group(2):
        try:
            key = bytes.fromhex(match.group(2)).decode("ascii")
        except (ValueError, UnicodeDecodeError):
            key = None
    return fields, key


# The kernel logs an untrusted string quoted when every byte is printable
# ASCII other than '"', and hex-encoded (upper case) otherwise; comm and exe
# are such strings. A quoted value therefore never holds a space or a quote,
# so the first " comm=" (the fields before it are numeric or kernel names)
# starts a value that cannot contain a forged " exe=".
UNTRUSTED = r'(?:"[!#-~]*"|(?:[0-9A-F]{2})+|\(null\))'
COMM_EXE = re.compile(r" comm=" + UNTRUSTED + r" exe=(" + UNTRUSTED + r")(?: |$)")


def syscall_exe(line: str) -> str | None:
    """The executable path of the audited process, or None when the record
    has none or is not in the kernel's canonical encoding."""
    # A record with more than one of either field is not the kernel's.
    if line.count(" comm=") != 1 or line.count(" exe=") != 1:
        return None
    match = COMM_EXE.match(line, line.index(" comm="))
    if not match:
        return None
    value = match.group(1)
    if value == "(null)":
        return None
    if value.startswith('"'):
        return value[1:-1]
    try:
        decoded = bytes.fromhex(value).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None
    # A path the kernel would have quoted is not the kernel's encoding.
    if re.fullmatch(r'[!#-~]*', decoded):
        return None
    return decoded


def syscall_origin(fields: dict, exe: str | None) -> str:
    """Who made an audited change: "lcm" when LCM's pinned root program made
    it on behalf of LCM's systemd unit, that is the executable is listed, the
    process runs as root (the backup worker runs the same program as a
    service account) and its login UID is unset (an operator's sudo keeps
    theirs). "package" when the system package manager made it as root,
    whoever started it. Anything else, including a missing or unreadable
    field, is "other"."""
    if fields.get("uid") != "0" or fields.get("euid") != "0":
        return "other"
    if exe in PACKAGE_PROGRAMS:
        return "package"
    if exe not in LCM_PROGRAMS:
        return "other"
    if fields.get("auid") not in ("-1", str(UNSET_AUID)):
        return "other"
    return "lcm"


def token_path(config: dict) -> Path:
    """The ingest token: a systemd credential of the collector unit, so that
    the file it comes from stays readable by root alone."""
    name = config.get("tokenCredential")
    if name is None:
        return Path(config["tokenFile"])
    directory = os.environ.get("CREDENTIALS_DIRECTORY")
    if not isinstance(name, str) or not CREDENTIAL.fullmatch(name) or not directory or not os.path.isabs(directory):
        raise OSError("Collector credential unavailable")
    return Path(directory) / name


def event(config: dict, source: str, fingerprint: str, summary: str, *,
          identity: str, observed: float | None = None, status: str = "firing",
          severity: str = "warning", historical: bool = False) -> dict:
    when = observed or time.time()
    if source not in {"nginx", "auditd", "aide", "collector"}:
        raise ValueError("Unsupported event source")
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,100}", fingerprint):
        raise ValueError("Invalid fingerprint")
    return {
        "eventId": hashlib.sha256((config["machineId"] + source + identity).encode()).hexdigest(),
        "machineId": config["machineId"], "source": source, "fingerprint": fingerprint,
        "status": status, "severity": severity, "summary": summary[:500],
        "observedAt": stamp(when), "historical": historical or time.time() - when > 600,
    }


class Collector:
    def __init__(self, config: dict, state_path: Path):
        self.config = config
        self.path = state_path
        self.state = read_json(state_path) if state_path.exists() else {
            "version": 1, "cursors": {}, "queue": [], "seen": {}, "health": {},
            "dropped": 0, "nginx": {}, "auditPending": {}, "lastDelivery": None,
        }
        if self.state.get("version") != 1:
            raise ValueError("Unsupported collector state version")
        self.now = time.time()

    def make_room(self, low: bool) -> bool:
        """Free a queue slot for a new item. Items derived from the Nginx
        log, which the web server's account can write, are low priority:
        they are bounded to MAX_LOW_QUEUE and are evicted first, so that
        they never push out audit, AIDE or collector health events."""
        queue = self.state["queue"]
        lows = [row for row in queue if is_low(row)]
        if low and len(lows) >= MAX_LOW_QUEUE:
            queue.remove(lows[0])
            self.state["dropped"] += 1
        if len(queue) < MAX_QUEUE:
            return True
        if lows and lows[0] in queue:
            queue.remove(lows[0])
        elif low:
            # Only high priority items left: the low one is the loss.
            self.state["dropped"] += 1
            return False
        else:
            queue.pop(0)
        self.state["dropped"] += 1
        return True

    def enqueue(self, item: dict) -> None:
        queue = self.state["queue"]
        if any(row.get("event", {}).get("eventId") == item["eventId"] for row in queue):
            return
        if self.make_room(item["source"] == "nginx"):
            queue.append({"event": item, "created": self.now, "attempts": 0, "retryAt": 0})

    def enqueue_traffic(self, item: dict) -> None:
        identity = hashlib.sha256(json.dumps(item, sort_keys=True).encode()).hexdigest()
        if any(row.get("trafficId") == identity for row in self.state["queue"]):
            return
        if self.make_room(True):
            self.state["queue"].append({"kind": "traffic", "traffic": item, "trafficId": identity,
                                        "created": self.now, "attempts": 0, "retryAt": 0})

    def health(self, key: str, problem: bool, summary: str) -> None:
        current = self.state["health"].get(key)
        if current is None and not problem:
            self.state["health"][key] = {"problem": False, "changed": self.now}
            return
        if current and current["problem"] == problem:
            if problem:
                current["last"] = self.now
            return
        self.state["health"][key] = {"problem": problem, "changed": self.now}
        if problem:
            self.state["health"][key]["last"] = self.now
        self.enqueue(event(self.config, "collector", key, summary, identity=f"{key}:{self.now}",
                           status="firing" if problem else "resolved"))

    def settle_gaps(self) -> None:
        """Drop one-time gaps from the status once they stop recurring."""
        for key, entry in list(self.state["health"].items()):
            if not key.startswith(GAP_KINDS) or not entry.get("problem"):
                continue
            if self.now - entry.get("last", entry.get("changed", 0)) >= GAP_QUIET:
                self.state["health"][key] = {"problem": False, "changed": self.now}

    def lines(self, name: str, path: Path) -> list[bytes]:
        """Drain a retained predecessor before a new inode; checkpoint complete lines only."""
        try:
            info = path.stat()
            if not path.is_file():
                raise OSError("Not a regular input file")
        except OSError:
            self.health(f"input:{name}", True, f"Security input unavailable: {name}.")
            return []
        self.health(f"input:{name}", False, f"Security input restored: {name}.")
        cursor = self.state["cursors"].get(name)
        inode = [info.st_dev, info.st_ino]
        if cursor is None:
            self.state["cursors"][name] = {"inode": inode, "offset": info.st_size,
                                               "started": self.now}
            return []
        candidate = path
        rotated = cursor["inode"] != inode
        if rotated:
            candidate = None
            for index, child in enumerate(path.parent.iterdir()):
                if index >= 256:
                    break
                try:
                    stat = child.stat()
                    if [stat.st_dev, stat.st_ino] == cursor["inode"] and child.is_file():
                        candidate = child
                        break
                except OSError:
                    continue
            if candidate is None:
                self.health(f"rotation:{name}", True,
                            f"Security log rotation gap: {name}; predecessor no longer readable.")
                cursor.update(inode=inode, offset=0)
                candidate = path
                rotated = False
        result = []
        used = 0
        try:
            with candidate.open("rb") as stream:
                if os.fstat(stream.fileno()).st_size < cursor["offset"]:
                    self.health(f"truncate:{name}", True,
                                f"Security input truncated: {name}; collection gap recorded.")
                    cursor["offset"] = 0
                stream.seek(cursor["offset"])
                while used < MAX_READ:
                    position = stream.tell()
                    line = stream.readline(MAX_LINE + 1)
                    if not line:
                        break
                    used += len(line)
                    if len(line) > MAX_LINE:
                        self.health(f"oversize:{name}", True,
                                    f"Oversized security record discarded: {name}.")
                        while line and not line.endswith(b"\n") and used < MAX_READ:
                            line = stream.readline(MAX_LINE + 1)
                            used += len(line)
                        if not line.endswith(b"\n"):
                            # Skip the rest on a later poll without treating it as a record.
                            cursor["discard"] = True
                        cursor["offset"] = stream.tell()
                        continue
                    if cursor.get("discard"):
                        cursor["offset"] = stream.tell()
                        if line.endswith(b"\n"):
                            cursor.pop("discard", None)
                        continue
                    if not line.endswith(b"\n"):
                        stream.seek(position)
                        break
                    cursor["offset"] = stream.tell()
                    result.append(line)
                remaining = os.fstat(stream.fileno()).st_size - cursor["offset"]
            if rotated and 0 < remaining <= MAX_LINE and used < MAX_READ:
                self.health(f"partial:{name}", True,
                            f"Incomplete record in rotated security input discarded: {name}.")
                cursor["offset"] += remaining
                remaining = 0
            self.health(f"backlog:{name}", remaining > MAX_READ,
                        f"Security input backlog {'exceeds one read budget' if remaining > MAX_READ else 'cleared'}: {name}.")
            self.state.setdefault("inputRemaining", {})[name] = remaining
            if rotated and remaining == 0:
                cursor.update(inode=inode, offset=0)
                result.extend(self.lines(name, path))
        except OSError:
            self.health(f"read:{name}", True, f"Security input read failed: {name}.")
        return result

    def nginx(self, lines: list[bytes]) -> None:
        totals = self.state["nginx"]
        traffic = self.state.setdefault("traffic", {})
        finalized = self.state.setdefault("trafficFinalizedUntil", {})
        services = {measurement.get("service", "") for measurement in traffic.values()}
        bad = 0
        for line in lines:
            try:
                # The web server's account can write this log: every line is
                # untrusted. Anything unexpected, including nesting deep enough
                # to exhaust recursion, discards the line, never the collector.
                if len(line) > MAX_LINE:
                    raise ValueError("Oversized Nginx record")
                row = json.loads(line)
                if not isinstance(row, dict):
                    raise ValueError("Nginx record is not an object")
                when = epoch(str(row.get("time", row.get("timestamp", ""))))
                if when > self.now + 300 or when < self.now - 30 * 86400:
                    raise ValueError("Out-of-retention Nginx timestamp")
                category = row.get("category")
                if category in ("", "health", None):
                    continue
                route = category if category in TRAFFIC else "other"
                service = row.get("service")
                service = service if isinstance(service, str) and SERVICE.fullmatch(service) else ""
                if service and service not in services:
                    if len(services) > MAX_SERVICES:
                        # Bounded distinct services: the rest counts unassigned.
                        self.health("traffic:capacity", True, "Too many distinct Nginx services; extra traffic counted unassigned.")
                        service = ""
                    else:
                        services.add(service)
                code = int(row.get("status", 0))
                duration = response_ms(row)
                response_bytes = int(row.get("bytes_sent", 0))
                request_bytes = int(row.get("request_length", 0))
                if not math.isfinite(duration) or not 0 <= duration <= 86400000 or min(response_bytes, request_bytes) < 0 or max(response_bytes, request_bytes) > 2 ** 63 - 1 or not 100 <= code <= 599:
                    raise ValueError("Invalid Nginx measurement")
                req = str(row.get("request_limit", row.get("limit_req", "")))
                conn = str(row.get("connection_limit", row.get("limit_conn", "")))
                limited = any(value in {"REJECTED", "DELAYED", "REJECTED_DRY_RUN", "DELAYED_DRY_RUN"}
                              for value in (req, conn)) or code == 429
                bucket = int(when // 60) * 60
                stream = f"{service}:{route}"
                key = f"{bucket}:{stream}"
                if bucket + 60 <= finalized.get(stream, 0):
                    self.health("traffic:late", True, "Nginx records arrived after finalized metric window; metrics gap recorded.")
                else:
                    initial = {"machineId": self.config["machineId"],
                        "windowStart": stamp(bucket), "windowEnd": stamp(bucket + 60), "category": route,
                        "requests": 0, "status429": 0, "status5xx": 0, "dryRunHits": 0,
                        "requestTimeSumMs": 0.0, "requestTimeMaxMs": 0.0, "responseBytes": 0, "requestBytes": 0}
                    if service:
                        initial["service"] = service
                    measurement = traffic.setdefault(key, initial)
                    measurement["requests"] += 1
                    measurement["status429"] += int(code == 429)
                    measurement["status5xx"] += int(code >= 500)
                    measurement["dryRunHits"] += int(any(value.endswith("_DRY_RUN") for value in (req, conn)))
                    measurement["requestTimeSumMs"] += duration
                    measurement["requestTimeMaxMs"] = max(measurement["requestTimeMaxMs"], duration)
                    measurement["responseBytes"] += response_bytes
                    measurement["requestBytes"] += request_bytes
                if not limited and code < 500:
                    continue
                reason = "limit-observation" if limited else "server-error"
                key = f"{bucket}:{stream}:{reason}"
                value = totals.setdefault(key, {"count": 0, "when": bucket, "service": service,
                                                "route": route, "reason": reason})
                value["count"] += 1
            except Exception:  # noqa: BLE001 - any malformed line is discarded and counted
                bad += 1
        if bad:
            self.state["nginxDiscarded"] = self.state.get("nginxDiscarded", 0) + bad
            self.health("parse:nginx", True, "Malformed Nginx security records discarded.")
        for key, value in list(totals.items()):
            if value["when"] >= int(self.now // 60) * 60:
                continue
            service = value.get("service", "")
            fingerprint = ":".join(part for part in (value["reason"], service, value["route"]) if part)
            where = f"service={service}, category={value['route']}" if service else f"category={value['route']}"
            self.enqueue(event(self.config, "nginx", fingerprint,
                               f"Nginx {value['reason']}: {where}, records={value['count']} in one minute; observational signal, not proof of attack.",
                               identity=key, observed=value["when"], severity="info"))
            if self.now - value["when"] <= 600:
                self.state.setdefault("nginxActive", {})[fingerprint] = value["when"]
            del totals[key]
        readable = not self.state["health"].get("input:nginx", {}).get("problem", True)
        caught_up = self.state.get("inputRemaining", {}).get("nginx", 0) == 0
        if readable and caught_up:
            for key, measurement in sorted(list(traffic.items()), key=lambda pair: pair[1]["windowStart"]):
                end = epoch(measurement["windowEnd"])
                if end <= self.now - 120:
                    self.enqueue_traffic(measurement)
                    stream = f"{measurement.get('service', '')}:{measurement['category']}"
                    finalized[stream] = max(finalized.get(stream, 0), end)
                    del traffic[key]
        if len(traffic) > 1000:
            self.health("traffic:capacity", True, "Nginx unfinalized metric window capacity exceeded; oldest data dropped.")
            for key in sorted(traffic)[:len(traffic) - 1000]:
                del traffic[key]
        for fingerprint, last in list(self.state.setdefault("nginxActive", {}).items()):
            if readable and caught_up and self.now - last >= 300:
                self.enqueue(event(self.config, "nginx", fingerprint,
                                   "Nginx signal quiet for five minutes while security log remains readable.",
                                   identity=f"recovery:{fingerprint}:{last}", status="resolved", severity="info"))
                del self.state["nginxActive"][fingerprint]
        if len(totals) > 100:
            self.health("capacity:nginx", True, "Nginx aggregation capacity exceeded; data discarded.")
            self.state["nginx"] = {}

    def audit(self, lines: list[bytes]) -> None:
        pending = self.state["auditPending"]
        for raw in lines:
            # Enriched records append interpreted fields after \x1d; only the
            # raw part counts.
            line = raw.decode("utf-8", errors="replace").rstrip("\n").split("\x1d", 1)[0]
            record = re.match(r"type=(\w+) msg=audit\((\d+(?:\.\d+)?):(\d+)\):", line)
            if not record:
                continue
            kind, when, serial = record.groups()
            observed = float(when)
            if observed > self.now + 300 or observed < self.now - 30 * 86400:
                self.health("parse:audit-time", True, "Audit record timestamp outside retention or clock tolerance; collection gap.")
                continue
            identity = f"{when}:{serial}"
            row = pending.setdefault(identity, {"when": observed, "first": self.now})
            if kind == "SYSCALL":
                fields, key = syscall_fields(line)
                for name in ("auid", "uid", "euid", "syscall"):
                    if re.fullmatch(r"-?\d+", fields.get(name, "")):
                        row[name] = int(fields[name])
                row["success"] = fields.get("success") if fields.get("success") in ("yes", "no") else "unknown"
                row["origin"] = syscall_origin(fields, syscall_exe(line))
                category = re.fullmatch(r"wssec_([a-z]+)", key or "")
                if category and category.group(1) in CATEGORIES:
                    row["category"] = category.group(1)
            if kind == "EOE":
                self.finish_audit(identity, row)
                pending.pop(identity, None)
        for identity, row in list(pending.items()):
            if self.now - row["first"] > 10:
                self.finish_audit(identity, row)
                del pending[identity]
        while len(pending) > 500:
            pending.pop(next(iter(pending)))
            self.health("capacity:audit", True, "Audit aggregation capacity exceeded; collection gap recorded.")
        self.flush_audit()

    def finish_audit(self, identity: str, row: dict) -> None:
        """Count a finished record in its group of the current minute.

        A deployment writes thousands of files below a watched directory;
        one summary per category, origin, actor and result each minute keeps
        that from filling the bounded delivery queue."""
        if "category" not in row:
            return
        auid = row.get("auid")
        actor = "unset" if auid in (None, -1, UNSET_AUID) else str(auid)
        effective = str(row.get("euid", "unknown"))
        result = str(row.get("success", "unknown"))
        origin = "lcm" if row.get("origin") == "lcm" else "other"
        bucket = int(self.now // 60) * 60
        groups = self.state.setdefault("auditGroups", {})
        # Groups of other changes keep the key, and so the event identity,
        # they had before origins were told apart.
        key = f"{bucket}:{row['category']}:{actor}:{effective}:{result}" + (":lcm" if origin == "lcm" else "")
        if key not in groups and len(groups) >= MAX_AUDIT_GROUPS:
            self.health("capacity:audit", True, "Audit aggregation capacity exceeded; collection gap recorded.")
            return
        group = groups.setdefault(key, {"bucket": bucket, "first": row["when"], "count": 0, "category": row["category"],
                                        "origin": origin, "actor": actor, "effective": effective, "result": result})
        group["count"] += 1
        # Package manager changes share the group of other changes, so one
        # summary says how much of a minute's change the package manager made.
        if row.get("origin") == "package":
            group["package"] = group.get("package", 0) + 1
        group["first"] = min(group["first"], row["when"])

    def flush_audit(self) -> None:
        groups = self.state.setdefault("auditGroups", {})
        current = int(self.now // 60) * 60
        for key, group in sorted(groups.items()):
            if group["bucket"] >= current:
                continue
            # Groups saved by an earlier collector have no origin.
            lcm = group.get("origin") == "lcm"
            packaged = 0 if lcm else group.get("package", 0)
            origin = "lcm" if lcm else "package" if packaged == group["count"] else "other"
            mixed = f", packageManager={packaged}" if 0 < packaged < group["count"] else ""
            summary = (f"Sensitive change: category={group['category']}, origin={origin}, "
                       f"loginUid={group['actor']}, effectiveUid={group['effective']}, result={group['result']}, "
                       f"records={group['count']} in one minute{mixed}; details remain in protected local audit log.")
            # The fingerprint of other changes stays the one existing
            # incidents carry; LCM's own changes become incidents of their own.
            fingerprint = f"change:{group['category']}" + (":lcm" if lcm else "")
            self.enqueue(event(self.config, "auditd", fingerprint, summary,
                               identity=key, observed=group["first"],
                               severity="info" if group["category"] == "probe" else "warning"))
            del groups[key]

    def reports(self, reports: Path) -> None:
        for name, overdue in (("audit-status", 180), ("aide-status", 30 * 3600)):
            try:
                row = read_json(reports / f"{name}.json", 65536)
                observed = epoch(row["observedAt"])
                stale = self.now - observed > overdue or observed > self.now + 300
                self.health(f"stale:{name}", stale,
                            f"{name} report {'overdue or invalid' if stale else 'fresh again'}.")
                if name == "audit-status":
                    lost = int(row.get("lost", 0))
                    previous = self.state.get("auditLost")
                    loss = (previous is not None and lost > previous) or (previous is None and lost > 0)
                    self.health("audit:loss", loss, "Audit kernel lost counter increased; evidence gap." if loss else "Audit lost counter no longer increasing.")
                    self.state["auditLost"] = lost
                    backlog = int(row.get("backlog", 0))
                    limit = int(row.get("backlogLimit", 0))
                    self.health("audit:backlog", limit > 0 and backlog >= limit * 0.8,
                                "Audit backlog near capacity." if limit > 0 and backlog >= limit * 0.8 else "Audit backlog below warning threshold.")
                    self.health("audit:disabled", row.get("enabled") != 1 or not row.get("rulesLoaded", False),
                                "Audit is disabled, immutable, or managed watch rules are missing." if row.get("enabled") != 1 or not row.get("rulesLoaded", False) else "Audit enabled with managed watch rules.")
                else:
                    run_id = str(row.get("runId", ""))
                    if run_id and run_id != self.state.get("aideRun"):
                        self.state["aideRun"] = run_id
                        result = row.get("result")
                        if result in {"changed", "error", "baseline-missing"}:
                            self.enqueue(event(self.config, "aide", "integrity", f"AIDE result={result}; additionsDetected={bool(row.get('added', 0))}, removalsDetected={bool(row.get('removed', 0))}, changesDetected={bool(row.get('changed', 0))}; review protected local report; baseline not updated.",
                                               identity=run_id, observed=observed,
                                               severity="critical" if result == "error" else "warning"))
                        elif result == "clean":
                            self.enqueue(event(self.config, "aide", "integrity", "AIDE check clean against reviewed baseline.",
                                               identity=run_id, observed=observed, status="resolved", severity="info"))
            except (OSError, ValueError, KeyError, TypeError):
                self.health(f"missing:{name}", True, f"{name} report missing or invalid; monitoring gap.")
            else:
                self.health(f"missing:{name}", False, f"{name} report available again.")

    def delivery(self) -> None:
        expired = [row for row in self.state["queue"] if self.now - row["created"] >= MAX_AGE]
        if expired:
            self.state["dropped"] += len(expired)
            self.state["queue"] = [row for row in self.state["queue"] if self.now - row["created"] < MAX_AGE]
        if self.state["dropped"]:
            self.health("queue:loss", True, f"Security delivery queue discarded {self.state['dropped']} expired or excess summaries; local loss counter retained.")
        try:
            token = token_path(self.config).read_text(encoding="ascii").strip()
            if not token or len(token) > 4096 or any(char.isspace() for char in token):
                raise ValueError("Invalid token")
        except (OSError, ValueError, UnicodeError):
            self.state["deliveryError"] = "token unavailable or invalid"
            return
        endpoint = self.config["endpoint"]
        if endpoint == RELAY_ENDPOINT:
            opener = RelayOpener(RELAY_SOCKET)
            endpoint = RELAY_URL
        else:
            parsed = urllib.parse.urlsplit(endpoint)
            if parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "::1"} or parsed.path != "/api/v1/hooks/security" or parsed.username or parsed.password or parsed.query or parsed.fragment:
                raise ValueError("Collector endpoint must be loopback security ingest")
            # Disable environment proxy handling and redirects to prevent credential forwarding.
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        sent = 0
        # Audit, AIDE and health events go before anything from the Nginx log.
        for row in sorted(self.state["queue"], key=is_low):
            if sent >= 30:
                break
            if row["retryAt"] > self.now:
                continue
            target = endpoint + "/traffic" if row.get("kind") == "traffic" else endpoint
            payload = row["traffic"] if row.get("kind") == "traffic" else row["event"]
            request = urllib.request.Request(target, json.dumps(payload).encode(),
                                             {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}, method="POST")
            try:
                with opener.open(request, timeout=5) as response:
                    if response.status != 202:
                        raise ValueError("Unexpected ingest response")
                    payload = json.loads(response.read(16385))
                    if payload.get("accepted") is not True:
                        raise ValueError("Ingest rejected event")
            except urllib.error.HTTPError as error:
                if error.code not in PERMANENT_REJECTIONS:
                    row["attempts"] += 1
                    row["retryAt"] = self.now + min(1800, 5 * 2 ** min(row["attempts"], 9))
                    self.state["deliveryError"] = "ingest unavailable or rejected sanitized event"
                    break
                # A refused item, such as traffic of a service LCM does not
                # know, would refuse every retry; it is counted as lost
                # instead of blocking the queue.
                self.state["queue"].remove(row)
                self.state["dropped"] += 1
                self.state["deliveryError"] = "ingest unavailable or rejected sanitized event"
                continue
            except (OSError, ValueError, urllib.error.URLError):
                row["attempts"] += 1
                row["retryAt"] = self.now + min(1800, 5 * 2 ** min(row["attempts"], 9))
                self.state["deliveryError"] = "ingest unavailable or rejected sanitized event"
                # A shared dependency failure must not consume one timeout per queued item.
                break
            self.state["queue"].remove(row)
            self.state["lastDelivery"] = stamp(self.now)
            self.state.pop("deliveryError", None)
            sent += 1

    def poll(self) -> None:
        # Each batch is checkpointed with its cursor, so that a line can be
        # read at most once more after a crash, never in a loop.
        self.nginx(self.lines("nginx", Path(self.config["nginxLog"])))
        atomic_json(self.path, self.state)
        self.audit(self.lines("audit", Path(self.config["auditLog"])))
        atomic_json(self.path, self.state)
        self.reports(Path(self.config["reportsDir"]))
        self.settle_gaps()
        # Checkpoint queue and cursors before network I/O. Stable event IDs make retries safe.
        atomic_json(self.path, self.state)
        self.delivery()
        atomic_json(self.path, self.state)
        atomic_json(self.path.parent / "status.json", {"observedAt": stamp(), "queued": len(self.state["queue"]),
                    "dropped": self.state["dropped"], "lastDelivery": self.state["lastDelivery"],
                    "deliveryError": self.state.get("deliveryError"), "health": self.state["health"]}, 0o640)


def audit_status(reports: Path) -> None:
    trusted_root_path(reports)
    result = {"observedAt": stamp(), "enabled": 0, "lost": 0, "backlog": 0, "backlogLimit": 0,
              "rulesLoaded": False}
    try:
        output = subprocess.run(["/usr/sbin/auditctl", "-s"], capture_output=True, text=True, timeout=10, check=True).stdout
        values = dict(re.findall(r"^(\w+)\s+(\d+)\s*$", output, re.M))
        result.update(enabled=int(values.get("enabled", 0)), lost=int(values.get("lost", 0)),
                      backlog=int(values.get("backlog", 0)), backlogLimit=int(values.get("backlog_limit", 0)))
        rules = subprocess.run(["/usr/sbin/auditctl", "-l"], capture_output=True, text=True, timeout=10, check=True).stdout
        result["rulesLoaded"] = "wssec_accounts" in rules and "wssec_probe" in rules
    except (OSError, subprocess.SubprocessError, ValueError):
        result["error"] = "auditctl status unavailable"
    atomic_json(reports / "audit-status.json", result, 0o640)


def aide_check(config: Path, reports: Path, database: Path) -> None:
    trusted_root_path(reports)
    trusted_root_path(config)
    trusted_root_path(database.parent)
    if database.exists():
        trusted_root_path(database)
    lock = protected_root_file(reports / "aide.lock")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        return
    result = {"observedAt": stamp(), "runId": str(time.time_ns()), "added": 0, "removed": 0,
              "changed": 0, "result": "baseline-missing"}
    if database.exists():
        try:
            with protected_root_file(reports / "aide-last-output.txt") as output:
                os.ftruncate(output.fileno(), 0)
                def bound_file_size() -> None:
                    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024 * 1024, 16 * 1024 * 1024))
                completed = subprocess.run(["/usr/bin/aide", "--config", str(config), "--check"],
                                           stdout=output, stderr=subprocess.STDOUT, timeout=3600,
                                           preexec_fn=bound_file_size, check=False)
            code = completed.returncode
            result.update(result="clean" if code == 0 else "changed" if 0 < code <= 7 else "error",
                          added=int(bool(code & 1)) if 0 <= code <= 7 else 0,
                          removed=int(bool(code & 2)) if 0 <= code <= 7 else 0,
                          changed=int(bool(code & 4)) if 0 <= code <= 7 else 0)
        except (OSError, subprocess.SubprocessError):
            result["result"] = "error"
    atomic_json(reports / "aide-status.json", result, 0o640)
    lock.close()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("collect", "collector-status", "audit-status", "aide-check"))
    parser.add_argument("--config", default="/etc/workstation-security/collector.json")
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    if args.mode == "audit-status":
        audit_status(Path("/var/lib/workstation-security/reports"))
        return
    if args.mode == "aide-check":
        aide_check(Path("/etc/workstation-security/aide.conf"), Path("/var/lib/workstation-security/reports"),
                   Path("/var/lib/workstation-security/aide/aide.db"))
        return
    config = read_json(Path(args.config), 65536)
    state = Path(config["stateDir"])
    if args.mode == "collector-status":
        print(json.dumps(collector_status(state), separators=(",", ":")))
        return
    with (state / "collector.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        while True:
            collector = Collector(config, state / "state.json")
            collector.poll()
            if args.once:
                break
            time.sleep(15)


if __name__ == "__main__":
    main()
