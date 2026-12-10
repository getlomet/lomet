#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Chawin Sumitra

# Run a command under a PTY so OSC 11 queries behave as they do on a
# terminal. Optional: write an OSC 11 rgb reply when the query is seen, and
# write LOMET_PTY_INPUT in one write once LOMET_PTY_INPUT_AFTER appears in
# the output (typed-ahead or pasted answers). With LOMET_PTY_CODE, answer the
# first confirm code prompt ("Type <code> to ...") once it shows: "shown"
# types the code on the screen, any other value is typed as it is, and
# LOMET_PTY_AFTER_CODE is typed right after it. Lines typed ahead of the
# prompt reach it first, one line a read, so they answer it. A program
# that holds the terminal can do this, which is why the confirm code raises
# the bar and is not a sandbox (docs/memory-design.md section 10).
# Exits 124 when the child does not exit within LOMET_PTY_TIMEOUT seconds.

from __future__ import annotations

import errno
import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time


def _winsize(columns: int) -> bytes:
    return struct.pack("HHHH", 24, columns, 0, 0)


def main() -> int:
    timeout = float(os.environ.get("LOMET_PTY_TIMEOUT", "1"))
    columns = int(os.environ.get("LOMET_PTY_COLS", "80"))
    reply = os.environ.get("LOMET_PTY_REPLY", "")
    typed = os.environ.get("LOMET_PTY_INPUT", "")
    typed_after = os.environ.get("LOMET_PTY_INPUT_AFTER", "").encode("utf-8")
    code_answer = os.environ.get("LOMET_PTY_CODE", "")
    after_code = os.environ.get("LOMET_PTY_AFTER_CODE", "")
    cwd = os.environ.get("LOMET_PTY_CWD", os.getcwd())
    argv = sys.argv[1:]
    if not argv:
        sys.stderr.write("usage: pty_run.py <command> [args...]\n")
        return 2

    child_env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("LOMET_PTY_")
    }

    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        os.execvpe(argv[0], argv, child_env)

    fcntl.ioctl(fd, termios.TIOCSWINSZ, _winsize(columns))
    started = time.monotonic()
    buf = b""
    replied = False
    output = b""

    def drain() -> None:
        nonlocal output
        while True:
            ready, _, _ = select.select([fd], [], [], 0)
            if not ready:
                return
            try:
                chunk = os.read(fd, 8192)
            except OSError as error:
                if error.errno == errno.EIO:
                    return
                raise
            if not chunk:
                return
            output += chunk
            sys.stdout.buffer.write(chunk)
            sys.stdout.buffer.flush()

    def maybe_reply() -> None:
        nonlocal replied, buf
        if replied or reply == "":
            return
        if b"\x1b]11;?" in buf:
            os.write(fd, reply.encode("utf-8"))
            replied = True

    def maybe_type() -> None:
        nonlocal typed
        if typed == "" or typed_after not in output:
            return
        os.write(fd, typed.encode("utf-8"))
        typed = ""

    def maybe_code() -> None:
        nonlocal code_answer
        if code_answer == "":
            return
        shown = re.search(rb"Type ([A-Z2-9]{5}) to [^\n]*: ", output)
        if shown is None:
            return
        answer = shown.group(1) if code_answer == "shown" else code_answer.encode("utf-8")
        # Lines typed after the code come after it in the terminal's queue.
        os.write(fd, answer + b"\n" + after_code.encode("utf-8"))
        code_answer = ""

    while True:
        remaining = timeout - (time.monotonic() - started)
        if remaining <= 0:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                os.waitpid(pid, 0)
            except ChildProcessError:
                pass
            drain()
            sys.stderr.write("TIMEOUT\n")
            return 124

        waited, status = os.waitpid(pid, os.WNOHANG)
        if waited != 0:
            drain()
            if os.WIFEXITED(status):
                return os.WEXITSTATUS(status)
            if os.WIFSIGNALED(status):
                return 128 + os.WTERMSIG(status)
            return 1

        ready, _, _ = select.select([fd], [], [], min(0.05, remaining))
        if not ready:
            continue
        try:
            chunk = os.read(fd, 8192)
        except OSError as error:
            if error.errno == errno.EIO:
                continue
            raise
        if not chunk:
            continue
        buf += chunk
        output += chunk
        sys.stdout.buffer.write(chunk)
        sys.stdout.buffer.flush()
        maybe_reply()
        maybe_type()
        maybe_code()


if __name__ == "__main__":
    sys.exit(main())
