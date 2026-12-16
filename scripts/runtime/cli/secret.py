#!/usr/bin/env python3
"""`wezdeck secret`: this machine's secrets, outside every agent's environment.

Files: ~/.config/wezdeck/secrets/<name>.env (0600, KEY=VALUE). They are not in
shell-env.d, so nothing exports them; `run` hands them to one command. This
stops accidental printing. It is no boundary against a process of the same
user that means to read the files.
"""
import getpass
import hashlib
import os
import re
import secrets
import shlex
import string
import subprocess
import sys
import tempfile
from pathlib import Path

STORE = Path(os.environ.get("WEZDECK_SECRETS_DIR") or Path.home() / ".config/wezdeck/secrets")
SHELL_ENV = Path(os.environ.get("SHELL_ENV_DIR") or Path.home() / ".config/shell-env.d")
NAME = re.compile(r"^[a-z0-9][a-z0-9-]*$")
KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
LINE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$")
SECRETISH = re.compile(r"TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_KEY", re.I)
USAGE = """usage: wezdeck secret <command>
  ls                              names and keys (no values)
  show [NAME]                     masked values: head…tail, length, fingerprint
  set NAME KEY [--stdin]          type the value in a terminal (hidden)
  gen NAME KEY                    store a random value without showing it
  unset NAME KEY                  remove one key
  import NAME                     move shell-env.d/NAME.env here: no longer exported
  run NAME[,NAME] -- CMD [ARGS]   run one command with these secrets"""


class Fail(Exception):
    pass


def path_of(name):
    if not NAME.match(name):
        raise Fail("a name is a-z, 0-9 and dashes")
    return STORE / f"{name}.env"


def parse(text, where):
    """Literal KEY=VALUE only: a line that needs a shell is refused, not guessed."""
    out = {}
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        match = LINE.match(line)
        try:
            words = shlex.split(match[2], comments=True) if match else None
        except ValueError:
            words = None
        if words is None or len(words) > 1 or ("$" in match[2] and "'" not in match[2]) or "`" in match[2]:
            raise Fail(f"{where}:{number}: not a plain KEY=VALUE line")
        out[match[1]] = words[0] if words else ""
    return out


def load(name):
    path = path_of(name)
    if not path.is_file():
        raise Fail(f"no secret named {name}; see: wezdeck secret ls")
    return parse(path.read_text(), path.name)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(path.parent, 0o700)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")  # 0600
    try:
        with os.fdopen(fd, "w") as handle:
            handle.write(text)
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


def store(name, key, value):
    if not KEY.match(key):
        raise Fail("a key is letters, digits and underscores")
    if not value or "\n" in value or "\0" in value:
        raise Fail("the value is empty or has more than one line")
    path = path_of(name)
    lines = path.read_text().splitlines() if path.is_file() else []
    old = parse("\n".join(lines), path.name).get(key)
    fresh = f"{key}={shlex.quote(value)}"
    at = [i for i, line in enumerate(lines) if (m := LINE.match(line)) and m[1] == key]
    if at:
        lines[at[-1]] = fresh
    else:
        lines.append(fresh)
    write(path, "\n".join(lines) + "\n")
    if load(name).get(key) != value:
        raise Fail("the stored value does not read back")
    print(f"{name}.{key}: {mask(old) if old else '(new)'} -> {mask(value)}")


def mask(value):
    head = 4 if len(value) >= 20 else 2 if len(value) >= 12 else 0
    shown = f"{value[:head]}…{value[-head:]}" if head else "***"
    digest = hashlib.sha256(value.encode()).hexdigest()[:8]
    return f"{shown} len={len(value)} fp={digest}"


def names():
    return sorted(p.stem for p in STORE.glob("*.env")) if STORE.is_dir() else []


def exported_files():
    """shell-env.d files that still hand a secret to every agent."""
    for path in sorted(SHELL_ENV.glob("*.env")) if SHELL_ENV.is_dir() else []:
        keys = [m[1] for line in path.read_text().splitlines() if (m := LINE.match(line)) and SECRETISH.search(m[1])]
        if keys:
            yield path.stem, keys


def cmd_ls():
    for name in names():
        keys = load(name)
        print(f"{name}: {' '.join(keys)}")
        loose = [k for k in keys if k in os.environ]
        if loose:
            print(f"  ! still in this environment: {' '.join(loose)}")
    rest = list(exported_files())
    if rest:
        print("exported to every agent (wezdeck secret import NAME):")
        for name, keys in rest:
            print(f"  {name}: {' '.join(keys)}")


def cmd_show(name=None):
    for each in [name] if name else names():
        values = load(each)
        print(each)
        for key, value in values.items():
            print(f"  {key}: {mask(value)}")


def cmd_set(name, key, *flags):
    path_of(name)
    if flags == ("--stdin",):
        value = sys.stdin.read().rstrip("\r\n")
    elif flags:
        raise Fail("set NAME KEY [--stdin]; a value is never an argument")
    elif not sys.stdin.isatty():
        raise Fail("set needs a terminal: the user types the value")
    else:
        value = getpass.getpass(f"{name}.{key} (hidden): ")
    store(name, key, value)


def cmd_gen(name, key):
    alphabet = string.ascii_letters + string.digits
    store(name, key, "".join(secrets.choice(alphabet) for _ in range(40)))


def cmd_unset(name, key):
    if key not in load(name):
        raise Fail(f"{name} has no key {key}")
    path = path_of(name)
    lines = [line for line in path.read_text().splitlines() if not ((m := LINE.match(line)) and m[1] == key)]
    if parse("\n".join(lines), path.name):
        write(path, "\n".join(lines) + "\n")
    else:
        path.unlink()
    print(f"removed {name}.{key}")


def cmd_import(name):
    target, source = path_of(name), SHELL_ENV / f"{name}.env"
    if target.exists():
        raise Fail(f"{name} exists already")
    if source.is_symlink() or not source.is_file():
        raise Fail(f"{source} is not a file of its own")
    values = parse(source.read_text(), source.name)
    if not values:
        raise Fail(f"{source} holds no value")
    write(target, source.read_text())
    if load(name) != values:
        raise Fail(f"the copy differs; {source} is untouched")
    source.unlink()
    print(f"moved {name}: {' '.join(values)}")
    print("running shells and agents keep the old variables until they restart")


def cmd_run(args):
    if len(args) < 3 or args[1] != "--":
        raise Fail("run NAME[,NAME] -- CMD [ARGS]")
    values = {}
    for name in args[0].split(","):
        values.update(load(name))
    env, command = {**os.environ, **values}, args[2:]
    if sys.stdout.isatty() and sys.stderr.isatty():
        os.execvpe(command[0], command, env)
    # no terminal: an agent or a log reads this, so values come out as their key
    hide = sorted(((v.encode(), k) for k, v in values.items() if len(v) >= 8), key=lambda x: -len(x[0]))
    child = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    for line in child.stdout:
        for value, key in hide:
            line = line.replace(value, f"<{key}>".encode())
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()
    code = child.wait()
    return code if code >= 0 else 128 - code


def main(argv):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(USAGE)
        return 0
    command, args = argv[0], argv[1:]
    if command == "run":
        return cmd_run(args)
    table = {"ls": cmd_ls, "show": cmd_show, "set": cmd_set, "gen": cmd_gen, "unset": cmd_unset, "import": cmd_import}
    if command not in table:
        raise Fail(USAGE)
    try:
        return table[command](*args) or 0
    except TypeError as err:
        if "positional argument" in str(err):
            raise Fail(USAGE) from None
        raise


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (Fail, OSError) as error:
        print(f"wezdeck secret: {error}", file=sys.stderr)
        sys.exit(2)
