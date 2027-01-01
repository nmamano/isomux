"""Linux container supervisor. Private Unix RPC, no HTTP or provider secrets.

Each app invocation has its own subreaper. A normal shell exit still waits for
descendant cleanup. Unexpected worker death stops the container supervisor;
Docker then removes the namespace rather than letting an orphan retain a port.
RSS/process-count checks are sampled safeguards, NOT cgroup hard limits.
"""
import collections
import copy
import ctypes
import fcntl
import json
import os
from pathlib import Path
import re
import select
import signal
import socket
import subprocess
import sys
import time

MAX_FRAME = 1024 * 1024
MIB = 1024 * 1024
# The memory limit of an app without a stated one never goes below this.
MIN_DEFAULT_MEMORY_MB = 512
MAX_PROCESSES = 256
LOG_BYTES = 2 * 1024 * 1024
RESTART_DELAY = 2
START_LIMIT = 5
START_WINDOW = 60
# Seconds an app monitor has to start its app before it gets one SIGTERM.
READY_TIMEOUT = 30
# Seconds an app monitor has to end its app and write its receipt.
HALT_TIMEOUT = 12
# Seconds a client has to send its whole control request.
REQUEST_TIMEOUT = 2
# Office restart delay: doubles per exit up to the maximum, and returns to the
# start value after a run of at least OFFICE_STABLE_RUN seconds.
OFFICE_BACKOFF_START = 2
OFFICE_BACKOFF_MAX = 60
OFFICE_STABLE_RUN = 60
# Office output read per loop turn, so that the control socket is still served.
OFFICE_DRAIN_BYTES = 1024 * 1024
STOP_SIGNALS = {signal.SIGTERM, signal.SIGINT}
NAME = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z")


SECRETS_LINE = re.compile(r'([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\["\\`$])*)"\Z')
SECRETS_ESCAPE = re.compile(r'\\(["\\`$])')


def parse_secrets_env(text):
    """The exact inverse of renderSecretsEnv (server/app-secrets.ts): a dict
    of the NAME="value" lines of an app's secrets file. A line of another
    shape is skipped. Never logs a value."""
    env = {}
    for line in text.split("\n"):
        match = SECRETS_LINE.match(line)
        if match:
            env[match.group(1)] = SECRETS_ESCAPE.sub(r"\1", match.group(2))
    return env


def memory_limit_mb(definition):
    """The app's stated limit, or half of the container's memory. The default
    lives here too because the apps start before the office does."""
    if "memoryMb" in definition:
        return definition["memoryMb"]
    total = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
    try:
        total = min(total, int(Path("/sys/fs/cgroup/memory.max").read_text()))
    except (OSError, ValueError):
        pass  # No file, or "max".
    return max(MIN_DEFAULT_MEMORY_MB, total // MIB // 2)


class SupervisionFatal(Exception):
    """Stops the container. Messages are fixed text, never app data."""


def write_json(path, value):
    tmp = path.with_suffix(".tmp")
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf8") as out:
        json.dump(value, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(tmp, path)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def open_log(path):
    return open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "ab", buffering=0)


def prctl(option, value):
    if ctypes.CDLL(None, use_errno=True).prctl(option, value, 0, 0, 0) != 0:
        raise SupervisionFatal("Required Linux process supervision is unavailable")


def descendants():
    """Return pid, start-time, RSS for this worker's tree, including adoptees."""
    rows = {}
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            raw = (entry / "stat").read_text()
            fields = raw[raw.rindex(")") + 2:].split()
            rows[int(entry.name)] = (int(fields[1]), fields[19], int(fields[21]) * os.sysconf("SC_PAGE_SIZE"))
        except (FileNotFoundError, ProcessLookupError):
            continue
    parents = {os.getpid()}
    found = {}
    while True:
        batch = {pid: row for pid, row in rows.items() if row[0] in parents and pid not in found}
        if not batch:
            return found
        found.update(batch)
        parents.update(batch)


def send_pid(pid, start_time, sig):
    # Open a pidfd and check start time after opening: never signal a reused PID.
    try:
        fd = os.pidfd_open(pid)
        try:
            raw = Path(f"/proc/{pid}/stat").read_text()
            if raw[raw.rindex(")") + 2:].split()[19] == start_time:
                signal.pidfd_send_signal(fd, sig)
        finally:
            os.close(fd)
    except (ProcessLookupError, FileNotFoundError):
        pass


def worker(root, name):
    parent = os.getppid()
    prctl(36, 1)  # PR_SET_CHILD_SUBREAPER: double-forked children return here.
    stopping = False

    def stop(_sig, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    prctl(1, signal.SIGTERM)  # PR_SET_PDEATHSIG
    if os.getppid() != parent:
        return 1
    # The supervisor starts this process with the stop signals blocked, so a
    # stop sent before the handlers existed is pending and arrives here. The
    # handler only sets a flag: a blocking call after this point is retried
    # after the signal (PEP 475), so a stop does not interrupt it.
    signal.pthread_sigmask(signal.SIG_UNBLOCK, STOP_SIGNALS)
    definition = json.loads((root / "definitions.json").read_text())[name]["definition"]
    env = dict(definition["env"])
    # Deliberately narrow inheritance. Deployment credentials and supervisor setup
    # secrets must never be copied into generated app environments.
    env.update(HOME=os.environ["HOME"], LANG="C.UTF-8")
    # The app's vault secrets (server/app-secrets.ts writes the file under
    # STATE_ROOT, the parent of this runtime directory), then the token, which
    # wins a shared name as the later EnvironmentFile does under systemd.
    # An unreadable file starts the app without them: a worker that dies
    # stops the whole container.
    secrets_path = root.parent / "secrets" / "apps" / f"{name}.env"
    try:
        env.update(parse_secrets_env(secrets_path.read_text(encoding="utf8")))
    except (OSError, ValueError):
        pass
    token_path = root / f"{name}.token.json"
    if token_path.exists():
        env["ISOMUX_APP_TOKEN"] = json.loads(token_path.read_text())
    if stopping:
        # Stopped before the app started: nothing to clean up.
        write_json(root / f"{name}.exit.json", {"code": 1})
        return 0
    try:
        child = subprocess.Popen(["/bin/sh", "-c", definition["command"]],
                                 cwd=definition["cwd"], env=env, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                 start_new_session=True)
    except OSError:
        write_json(root / f"{name}.exit.json", {"code": 1})
        return 0
    write_json(root / f"{name}.ready.json", {"ready": True})
    limit_mb = memory_limit_mb(definition)
    os.set_blocking(child.stdout.fileno(), False)
    log_path = root / f"{name}.log"
    log = open_log(log_path)
    failed = False
    over_memory = False
    cleanup_at = None
    exit_code = None
    try:
        while True:
            chunk = child.stdout.read(65536)
            if chunk:
                if log.tell() + len(chunk) > LOG_BYTES:
                    log.close()
                    os.replace(log_path, root / f"{name}.log.1")
                    log = open_log(log_path)
                log.write(chunk)
            if exit_code is None:
                exit_code = child.poll()
            tree = descendants()
            if sum(row[2] for row in tree.values()) > limit_mb * MIB:
                # An app that is already stopping does not stop for its memory.
                if not stopping and exit_code is None:
                    over_memory = True
                    log.write(f"Isomux: this app reached its memory limit of {limit_mb} MB and was stopped. "
                              f"To raise the limit: PATCH /api/apps/{name} with memoryMb.\n".encode())
                failed = True
                stopping = True
            if len(tree) > MAX_PROCESSES:
                failed = True
                stopping = True
            if stopping or exit_code is not None:
                if cleanup_at is None:
                    cleanup_at = time.monotonic()
                sig = signal.SIGKILL if time.monotonic() - cleanup_at > 2 else signal.SIGTERM
                for pid, (_, start_time, _) in tree.items():
                    send_pid(pid, start_time, signal.SIGCONT)
                    send_pid(pid, start_time, sig)
                # Reap adopted grandchildren as well as the shell. Do not reap
                # the shell before Popen captures its exit status.
                if exit_code is not None:
                    while True:
                        try:
                            pid, _ = os.waitpid(-1, os.WNOHANG)
                            if pid == 0:
                                break
                        except ChildProcessError:
                            break
                    if not descendants():
                        break
            select.select([child.stdout], [], [], 0.05)
        # A receipt distinguishes completed cleanup from unexpected worker loss.
        write_json(root / f"{name}.exit.json", {"code": 1 if failed else (exit_code or 0),
                                                "memoryLimitMb": limit_mb if over_memory else None})
        return 0
    finally:
        log.close()


class Supervisor:
    def __init__(self, root):
        self.root = root
        self.file = root / "definitions.json"
        self.records = json.loads(self.file.read_text()) if self.file.exists() else {}
        if not isinstance(self.records, dict):
            raise SupervisionFatal("Invalid supervisor state")
        self.live = {}
        # name -> [launch time, readiness SIGTERM sent]
        self.launched = {}
        # name -> the time when its monitor, asked to end the app, must be gone
        self.halting = {}
        # The halting apps that start again when their old process is gone.
        self.relaunch = set()
        self.runtime = {}
        self.attempts = {}
        self.next_start = {}
        self.committed = copy.deepcopy(self.records)
        for name, record in self.records.items():
            self.name(name)
            self.validate_definition(record["definition"])
            if record["definition"]["name"] != name:
                raise SupervisionFatal("Invalid app identity")
            if type(record["wanted"]) is not bool:
                raise SupervisionFatal("Invalid start intent")
            self.runtime[name] = {"state": "stopped", "restartCount": 0}
            if record["wanted"]:
                self.launch(name)

    def name(self, name):
        if not isinstance(name, str) or not NAME.fullmatch(name):
            raise ValueError("Invalid app name")
        return name

    def validate_definition(self, definition):
        self.name(definition["name"])
        if not isinstance(definition["command"], str) or not isinstance(definition["env"], dict):
            raise ValueError("Invalid app definition")
        if not Path(definition["cwd"]).is_absolute():
            raise ValueError("App working directory must be absolute")
        memory_mb = definition.get("memoryMb", 1)
        if type(memory_mb) is not int or memory_mb < 1:
            raise ValueError("Invalid app memory limit")

    def save(self):
        try:
            write_json(self.file, self.records)
        except OSError:
            self.records = copy.deepcopy(self.committed)
            raise
        self.committed = copy.deepcopy(self.records)

    def launch(self, name):
        if name in self.live:
            return
        now = time.monotonic()
        starts = [t for t in self.attempts.get(name, []) if now - t < START_WINDOW]
        if len(starts) >= START_LIMIT:
            self.runtime[name]["state"] = "failed"
            self.next_start.pop(name, None)
            return
        starts.append(now)
        self.attempts[name] = starts
        (self.root / f"{name}.exit.json").unlink(missing_ok=True)
        (self.root / f"{name}.ready.json").unlink(missing_ok=True)
        # The worker inherits blocked stop signals and unblocks them after it
        # installs its cleanup handler, so it can be signalled at any time.
        mask = signal.pthread_sigmask(signal.SIG_BLOCK, STOP_SIGNALS)
        try:
            # Worker exceptions go to a private local diagnostic file, never container logs.
            with open(self.root / f"{name}.worker.log", "wb") as log:
                proc = subprocess.Popen([sys.executable, __file__, "worker", str(self.root), name],
                                        stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)
        self.live[name] = proc
        self.launched[name] = [now, False]
        self.runtime.setdefault(name, {"restartCount": 0})["state"] = "starting"
        self.next_start.pop(name, None)

    def tick(self):
        for name, proc in list(self.live.items()):
            if proc.poll() is None:
                if name in self.halting:
                    if time.monotonic() > self.halting[name]:
                        raise SupervisionFatal("App cleanup did not finish; name and port remain reserved")
                    continue
                launched = self.launched[name]
                if self.runtime[name]["state"] != "starting":
                    continue
                if (self.root / f"{name}.ready.json").exists():
                    self.runtime[name]["state"] = "running"
                elif not launched[1] and time.monotonic() - launched[0] > READY_TIMEOUT:
                    # One SIGTERM, never SIGKILL: a killed monitor writes no
                    # receipt, which would stop the container. The exit receipt
                    # takes the crash path, so a wanted app retries.
                    proc.terminate()
                    launched[1] = True
                continue
            del self.live[name]
            del self.launched[name]
            receipt = self.root / f"{name}.exit.json"
            if proc.returncode != 0 or not receipt.exists():
                # An unproven cleanup is fatal to the container, never "stopped".
                raise SupervisionFatal("App monitor exited without proving cleanup")
            result = json.loads(receipt.read_text())
            code = result["code"]
            # Why the app last stopped, as memoryLimitHit in shared/types.ts.
            self.runtime[name].pop("memoryLimitHit", None)
            if result.get("memoryLimitMb"):
                self.runtime[name]["memoryLimitHit"] = {"limitMb": result["memoryLimitMb"], "stopped": True}
            if self.halting.pop(name, None) is not None:
                self.runtime[name]["state"] = "stopped"
                if name in self.relaunch:
                    self.relaunch.discard(name)
                    self.start_asked(name)
                continue
            self.runtime[name]["state"] = "failed" if code else "stopped"
            if code and self.records[name]["wanted"]:
                self.runtime[name]["restartCount"] += 1
                self.runtime[name]["state"] = "starting"
                self.next_start[name] = time.monotonic() + RESTART_DELAY
        for name, at in list(self.next_start.items()):
            if time.monotonic() >= at:
                self.launch(name)

    def start_asked(self, name):
        """A start somebody asked for: a new start window, and the restart
        count and the memory sign of the earlier run go. While the old process
        still ends, the start waits for that."""
        if name in self.halting:
            self.relaunch.add(name)
            return
        self.attempts[name] = []
        self.runtime[name]["restartCount"] = 0
        self.runtime[name].pop("memoryLimitHit", None)
        self.launch(name)

    def ask_halt(self, name):
        """Ask the app to end, with no wait: tick sees its end. A later ask
        moves no deadline. A start that waited for the end is dropped."""
        self.next_start.pop(name, None)
        self.relaunch.discard(name)
        proc = self.live.get(name)
        if proc is None:
            self.runtime.setdefault(name, {"restartCount": 0})["state"] = "stopped"
        elif name not in self.halting:
            proc.terminate()
            self.halting[name] = time.monotonic() + HALT_TIMEOUT

    def halt(self, name):
        self.ask_halt(name)
        # tick validates the cleanup receipt and holds the deadline.
        while name in self.live:
            self.tick()
            time.sleep(0.02)

    def call(self, request):
        self.tick()
        op = request["op"]
        if op == "ping":
            return True
        if op == "states":
            return {self.name(n): self.runtime.get(n, {"state": "unknown", "restartCount": 0}) for n in request["names"]}
        if op in ("install", "regenerate", "reinstall"):
            definition = request["definition"]
            self.validate_definition(definition)
            name = definition["name"]
            old = self.records.get(name)
            # An app that a queued stop still ends is at rest.
            was_active = name in self.next_start or (
                name in self.live and (name not in self.halting or name in self.relaunch))
            self.records[name] = {"definition": definition, "wanted": old["wanted"] if old else op != "regenerate"}
            self.save()
            self.runtime.setdefault(name, {"state": "stopped", "restartCount": 0})
            if op == "install" or (op == "reinstall" and (was_active or old is None)):
                self.halt(name)
                self.start_asked(name)
            return None
        name = self.name(request["name"])
        token_path = self.root / f"{name}.token.json"
        if op == "token.write":
            token = request["token"]
            if not isinstance(token, str) or len(token) > 16384:
                raise ValueError("Invalid app token")
            write_json(token_path, token)
            return None
        if op == "token.read":
            return json.loads(token_path.read_text()) if token_path.exists() else None
        if op == "token.remove":
            token_path.unlink(missing_ok=True)
            return None
        if op == "exists":
            return name in self.records
        if op == "descriptor.read":
            return self.records[name]["definition"]["descriptor"] if name in self.records else None
        if op in ("stop", "delete") and name not in self.records:
            return None
        if name not in self.records:
            raise ValueError("App is not installed")
        if op == "descriptor.restore":
            descriptor = request["descriptor"]
            # Restore only the installed environment snapshot, preserving command,
            # credentials and start intent. Parse the exact shared writer format.
            env = self.records[name]["definition"]["env"]
            for key in ("ISOMUX_APP_URL", "ISOMUX_APP_HOST", "__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS"):
                env.pop(key, None)
            for line in descriptor.splitlines():
                if line.startswith('Environment="'):
                    assignment = json.loads(line[len("Environment="):])
                    key, value = assignment.split("=", 1)
                    if key in ("ISOMUX_APP_URL", "ISOMUX_APP_HOST"):
                        env[key] = value
            if "ISOMUX_APP_URL" in env:
                from urllib.parse import urlparse
                env["__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS"] = urlparse(env["ISOMUX_APP_URL"]).hostname
            self.records[name]["definition"]["descriptor"] = descriptor
            self.save()
            return None
        if op in ("start", "stop", "restart", "delete"):
            self.records[name]["wanted"] = op in ("start", "restart")
            self.save()  # Stop intent survives a crash during cleanup.
            if op != "start":
                # The caller need not wait for the old process to end.
                if request.get("queue") is True and op != "delete":
                    self.ask_halt(name)
                else:
                    self.halt(name)
            if op in ("start", "restart"):
                self.start_asked(name)
            if op == "delete":
                del self.records[name]
                self.save()
                self.runtime.pop(name, None)
                self.attempts.pop(name, None)
                for suffix in ("token.json", "exit.json", "ready.json", "log", "log.1", "worker.log"):
                    (self.root / f"{name}.{suffix}").unlink(missing_ok=True)
            return None
        if op == "logs":
            count = max(0, min(1000, int(request["lines"])))
            if count == 0:
                return []
            lines = collections.deque(maxlen=count)
            for suffix in ("log.1", "log"):
                path = self.root / f"{name}.{suffix}"
                if path.exists():
                    with open(path, encoding="utf8", errors="replace") as src:
                        lines.extend(line.rstrip("\n")[-16384:] for line in src)
            # Keep the JSON RPC reply within the adapter's fixed response cap,
            # even when individual log lines contain many escaped characters.
            result = list(lines)
            while len(json.dumps(result).encode()) > MAX_FRAME and result:
                result.pop(0)
            return result
        raise ValueError("Unknown operation")


def receive(connection):
    # One deadline for the whole request: a client that sends slowly cannot
    # hold the supervisor loop longer than this.
    deadline = time.monotonic() + REQUEST_TIMEOUT
    data = bytearray()
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Request timed out")
        connection.settimeout(remaining)
        chunk = connection.recv(min(65536, MAX_FRAME + 1 - len(data)))
        if not chunk:
            break
        data.extend(chunk)
        if len(data) > MAX_FRAME:
            raise ValueError("Request too large")
    return json.loads(data)


def serve(root, office_command):
    os.umask(0o077)
    prctl(1, signal.SIGTERM)
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = open(root / "lock", "a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    supervisor = Supervisor(root)
    endpoint = root / "control.sock"
    endpoint.unlink(missing_ok=True)
    server = socket.socket(socket.AF_UNIX)
    server.bind(str(endpoint))
    os.chmod(endpoint, 0o600)
    server.listen(16)
    stopping = False

    def stop(_sig, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    office = None
    office_eof = False
    office_started = 0
    office_delay = 0
    office_at = 0
    office_log = open(root / "office.log", "ab") if office_command else None
    if office_command:
        # A slow log reader must never stall supervision.
        try:
            os.set_blocking(sys.stdout.fileno(), False)
        except OSError:
            pass

    def drain():
        """Copy waiting office output; return True at end of file."""
        nonlocal office_log
        total = 0
        while total < OFFICE_DRAIN_BYTES:
            try:
                chunk = os.read(office.stdout.fileno(), 65536)
            except BlockingIOError:
                return False
            if not chunk:
                return True
            total += len(chunk)
            if office_log.tell() + len(chunk) > LOG_BYTES:
                office_log.close()
                os.replace(root / "office.log", root / "office.log.1")
                office_log = open(root / "office.log", "ab")
            office_log.write(chunk)
            office_log.flush()
            # Cluster log pipelines read the container stdout; app
            # output stays in private files. Bytes that a full stdout
            # cannot take are dropped there, never from office.log.
            try:
                os.write(sys.stdout.fileno(), chunk)
            except OSError:
                pass
        return False

    try:
        while not stopping:
            supervisor.tick()
            if office is not None and office.poll() is not None:
                drain()
                office.stdout.close()
                ran = time.monotonic() - office_started
                if office_delay == 0 or ran >= OFFICE_STABLE_RUN:
                    office_delay = OFFICE_BACKOFF_START
                else:
                    office_delay = min(office_delay * 2, OFFICE_BACKOFF_MAX)
                office_at = time.monotonic() + office_delay
                code = office.returncode
                status = f"signal {-code}" if code < 0 else f"status {code}"
                sys.stderr.write(f"Office exited with {status}; restarting in {office_delay:g} s\n")
                sys.stderr.flush()
                office = None
            if office_command and office is None and time.monotonic() >= office_at:
                office = subprocess.Popen(office_command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                os.set_blocking(office.stdout.fileno(), False)
                office_started = time.monotonic()
                office_eof = False
            readable = [server]
            if office is not None and not office_eof:
                readable.append(office.stdout)
            ready = select.select(readable, [], [], 0.05)[0]
            if office is not None and office.stdout in ready:
                office_eof = drain()
            if server not in ready:
                continue
            connection, _ = server.accept()
            with connection:
                try:
                    request = receive(connection)
                    response = {"ok": True, "value": supervisor.call(request)}
                except SupervisionFatal as error:
                    # Tell the caller why before the container stops.
                    try:
                        connection.settimeout(2)
                        connection.sendall(json.dumps({"ok": False, "fatal": True, "error": str(error)}).encode())
                    except OSError:
                        pass
                    raise
                except (ValueError, KeyError, TypeError, OSError):
                    response = {"ok": False, "error": "Invalid request or supervisor storage failure"}
                try:
                    connection.settimeout(2)
                    connection.sendall(json.dumps(response).encode())
                except (BrokenPipeError, TimeoutError):
                    pass
    finally:
        server.close()
        endpoint.unlink(missing_ok=True)
        if office and office.poll() is None:
            office.terminate()
        for name in list(supervisor.live):
            supervisor.halt(name)
        if office:
            try:
                office.wait(timeout=5)
            except subprocess.TimeoutExpired:
                office.kill()
                office.wait()
            office.stdout.close()
        if office_log:
            office_log.close()


def run(argv):
    os.umask(0o077)
    mode = argv[1]
    if mode == "client":
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(18)
            connection.connect(argv[2])
            data = sys.stdin.buffer.read(MAX_FRAME + 1)
            if len(data) > MAX_FRAME:
                return 1
            connection.sendall(data)
            connection.shutdown(socket.SHUT_WR)
            parts = []
            while chunk := connection.recv(65536):
                parts.append(chunk)
            sys.stdout.buffer.write(b"".join(parts))
        return 0
    if mode == "worker":
        return worker(Path(argv[2]), argv[3])
    if mode == "serve":
        serve(Path(argv[2]), argv[3:])
        return 0
    if mode == "parse-secrets-env":
        # For tests: the parsed file as JSON on stdout.
        sys.stdout.write(json.dumps(parse_secrets_env(Path(argv[2]).read_text())))
        return 0
    return 1


def main():
    try:
        return run(sys.argv)
    except SupervisionFatal as error:
        # Fixed text: names the reason and carries no app data.
        sys.stderr.write(f"Container supervision failed: {error}\n")
        return 1
    except Exception:
        # Detailed exceptions can contain app-authored data. Keep them out of
        # container stdout/stderr; a failed control operation is visible via RPC.
        sys.stderr.write("Container supervision failed\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
