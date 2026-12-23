# Tells Auxin which steps of a request have begun. An OpenTelemetry SDK sends a span only once it has
# ended, so without this, long work doesn't show while it runs.
#
# Python runs a module of this name whenever it starts. Auxin puts this one on the PYTHONPATH of a service
# with "Show steps while they run" on, and so of every Python program that service starts, pip included. It
# must not break, slow down or print anything in any of them, and does nothing where no OpenTelemetry SDK
# sends to Auxin. It keeps to ASCII and old syntax, because a Python that can't read it prints an error.
import os
import sys

HERE = os.path.dirname(__file__)
# Auxin's receiver, then its pass-throughs to Langfuse, which spans can take instead.
PORTS = os.environ.get("AUXIN_LIVE_PORTS", "").split(",")
AUXIN = tuple("http://%s:%s/" % (host, port) for host in ("127.0.0.1", "localhost") for port in PORTS)
EVERY_S = 0.05
TIMEOUT_S = 2
FORK_WAIT_S = 0.2
MAX_WAITING = 2048
# Auxin keeps 16 KB of a text, once it has masked secrets in it, and takes 8 MB at a time.
MAX_TEXT = 32 * 1024
MAX_BODY = 4 * 1024 * 1024
REQUEST = (
    "POST /v1/auxin/start HTTP/1.1\r\nhost: 127.0.0.1:%s\r\nconnection: close\r\n"
    "content-type: application/json\r\ncontent-length: %d\r\n\r\n"
)

# Spans that have begun, on their way to the thread that reports them. That one starts with the first span.
waiting = None
# Ends that thread, once it has reported those.
end_thread = None


def quietly(run, *args):
    try:
        run(*args)
    except Exception:
        pass  # The service matters more than what Auxin shows of it.


def follow(sdk):
    """Has every tracer of the SDK report the spans it starts."""
    import functools

    start_span = sdk.Tracer.start_span

    @functools.wraps(start_span)
    def start_and_report(*args, **kwargs):
        span = start_span(*args, **kwargs)
        quietly(began, span)
        return span

    sdk.Tracer.start_span = start_and_report


def began(span):
    global waiting, end_thread
    # One that isn't sampled is never sent, so its end wouldn't come.
    if not span.get_span_context().trace_flags & 1:
        return
    spans = waiting
    if spans is None:
        # This, the thread and the socket below are Python's innermost ones. gevent and eventlet replace the
        # usual ones, and a mix of both kinds could stop the whole service.
        from _queue import SimpleQueue

        spans, running, ending = SimpleQueue(), SimpleQueue(), allocate_lock()
        ending.acquire()
        thread = start_thread(lambda: report_all(spans, running, ending))
        # Up to 3.9, Python crashes if it ends before a thread that it was asked for has begun.
        running.get(timeout=TIMEOUT_S)

        def end():
            ending.release()
            spans.put(None)
            running.get(timeout=FORK_WAIT_S)
            # Python is done with the thread, but the system may need a moment more.
            thread.join(FORK_WAIT_S) if thread else sleep(0.001)

        waiting, end_thread = spans, end
    if spans.qsize() < MAX_WAITING:
        spans.put(span)


def before_fork():
    """Ends the thread: what it holds at that moment would stay locked in the new process, and Python 3.12 and later
    warn about that. The next span starts another one, in both processes."""
    global waiting
    if waiting is not None:
        waiting = None
        quietly(end_thread)


def forked():
    """Another thread can have started a span since, and with it a thread that this process doesn't have."""
    global waiting
    waiting = None


def report_all(spans, running, ending):
    running.put(True)
    ended = False
    while not ended:
        batch = [spans.get()]
        ended = ending.acquire(timeout=EVERY_S)
        while not spans.empty():
            batch.append(spans.get())
        quietly(report, batch)
        del batch
    running.put(False)


def report(spans):
    """Sends the spans that are still open. Most have ended by now, and the SDK sends those itself."""
    starts = []
    size = 0
    for span in spans:
        try:
            if span.end_time is not None or not reaches_auxin(span):
                continue
            start = describe(span)
        except Exception:
            continue
        size += len(start) + 1  # The comma.
        if size < MAX_BODY:
            starts.append(start)
    if starts:
        send(b"[" + b",".join(starts) + b"]")


def reaches_auxin(span):
    """Whether Auxin will get this span's end. If not, it would seem to run forever."""
    first = span._span_processor
    return any(sends_to_auxin(processor, span) for processor in getattr(first, "_span_processors", [first]))


def sends_to_auxin(processor, span):
    exporter = getattr(processor, "span_exporter", None)
    # Langfuse's exporter can wrap the real one, to hide parts of a span at its end.
    if getattr(exporter, "_mask_otel_spans", None):
        return False
    exporter = getattr(exporter, "_exporter", exporter)
    if not str(getattr(exporter, "_endpoint", "")).startswith(AUXIN):
        return False
    # Its processor leaves out some spans, such as those that aren't about AI.
    if span.instrumentation_scope.name in (getattr(processor, "blocked_instrumentation_scopes", None) or []):
        return False
    wanted = getattr(processor, "_should_export_span", None)
    return wanted is None or bool(wanted(span))


def describe(span):
    """The span as JSON for Auxin's receiver, which masks secrets."""
    import json

    start = ids(span.get_span_context())
    start["parentSpanId"] = ids(span.parent)["spanId"] if span.parent else ""
    start["name"] = short(str(span.name))
    start["kind"] = span.kind.name.lower()
    start["service"] = str(span.resource.attributes.get("service.name", ""))
    start["startMs"] = span.start_time // 1000000 + span.start_time % 1000000 / 1e6
    start["attributes"] = [[key, short(value)] for key, value in span.attributes.items()]
    # A link can be to nothing: an id of zeros, which the receiver refuses.
    start["links"] = [ids(link.context) for link in span.links if link.context.is_valid]
    # Without an end once this program is gone, Auxin ends the span itself.
    start["pid"] = os.getpid()
    # Half a character, which a file name can have, isn't valid JSON for the receiver. Nor is NaN.
    return json.dumps(start, ensure_ascii=False, allow_nan=False, default=str).encode("utf-8", "replace")


def ids(context):
    return {"traceId": "%032x" % context.trace_id, "spanId": "%016x" % context.span_id}


def short(value):
    if isinstance(value, str):
        return value[:MAX_TEXT]
    if isinstance(value, (list, tuple)):
        return [short(item) for item in value]
    if isinstance(value, dict):
        return dict((key, short(item)) for key, item in value.items())
    return value


def send(body):
    # No HTTP library, as the SDK may record what those do.
    import _socket

    connection = _socket.socket(_socket.AF_INET, _socket.SOCK_STREAM)
    try:
        connection.settimeout(TIMEOUT_S)
        # Some programs let the system end them for writing to a closed connection. Auxin may hang up, so these
        # writes don't count: here by SO_NOSIGPIPE, which Python has no name for, elsewhere by MSG_NOSIGNAL.
        if sys.platform == "darwin":
            connection.setsockopt(_socket.SOL_SOCKET, 0x1022, 1)
        connection.connect(("127.0.0.1", int(PORTS[0])))
        connection.sendall((REQUEST % (PORTS[0], len(body))).encode() + body, getattr(_socket, "MSG_NOSIGNAL", 0))
        connection.recv(1024)
    finally:
        connection.close()


def lead():
    """Puts this file first on the path of the programs that this one starts, if it is on it."""
    path = os.environ.get("PYTHONPATH", "").split(os.pathsep)
    if HERE in path:
        path.remove(HERE)
        os.environ["PYTHONPATH"] = os.pathsep.join([HERE] + path)


def lead_after_launch(launcher):
    """opentelemetry-instrument puts a sitecustomize of its own first, then becomes the service."""
    execl = launcher.execl

    def lead_and_execl(*args):
        quietly(lead)
        execl(*args)

    launcher.execl = lead_and_execl


# What to do with a module once it has been loaded.
HOOKS = {"opentelemetry.sdk.trace": follow, "opentelemetry.instrumentation.auto_instrumentation": lead_after_launch}


class Finder(object):
    """Python asks this one first where a module is. It answers with what the others say."""

    @staticmethod
    def find_spec(name, path=None, target=None):
        if name not in HOOKS:
            return None
        for finder in sys.meta_path:
            find = getattr(finder, "find_spec", None)
            spec = find(name, path, target) if find and finder is not Finder else None
            if spec:
                quietly(watch, spec.loader, name)
                return spec
        return None


def watch(loader, name):
    exec_module = loader.exec_module

    def exec_and_hook(_, module):
        exec_module(module)
        loaded(name, module)

    # A method, as it was: other tools that watch for modules may pass it on.
    loader.exec_module = exec_and_hook.__get__(loader)


def loaded(name, module):
    hook = HOOKS.pop(name, None)
    if hook:
        quietly(hook, module)


def run_next():
    """Runs the sitecustomize that Python would have run without this one, on the path it would have had."""
    this = sys.modules.pop(__name__)
    sys.path[:] = [folder for folder in sys.path if folder != HERE]
    try:
        import sitecustomize
    except ImportError as error:
        if getattr(error, "name", __name__) != __name__:
            raise
        # There is none, and Python expects to find one after this.
        sys.modules[__name__] = this


# SimpleQueue came with 3.7.
if sys.version_info >= (3, 7):
    from _thread import allocate_lock
    from time import sleep

    try:
        # Since 3.13, one can wait for the end of such a thread.
        from _thread import start_joinable_thread as start_thread
    except ImportError:
        from _thread import start_new_thread

        def start_thread(run):
            start_new_thread(run, ())

    sys.meta_path.insert(0, Finder)
    if hasattr(os, "register_at_fork"):
        os.register_at_fork(before=before_fork, after_in_child=forked)
    for known in list(HOOKS):
        if known in sys.modules:
            loaded(known, sys.modules[known])

run_next()
lead()
