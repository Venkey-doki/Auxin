# "job": a request does 1.5 s of work before it is answered. Run it with `python job.py` or `uvicorn job:app`.
import asyncio

import uvicorn
from opentelemetry import propagate, trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

# With opentelemetry-instrument in front of it, it has an SDK already.
if not isinstance(trace.get_tracer_provider(), TracerProvider):
    provider = TracerProvider()
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    trace.set_tracer_provider(provider)


async def app(scope, receive, send):
    if scope["type"] != "http":
        return
    caller = propagate.extract({name.decode(): value.decode() for name, value in scope["headers"]})
    attributes = {"messaging.destination.name": "videos", "app.password": "hunter2"}
    with trace.get_tracer("auxin-fixture").start_as_current_span("resize video", caller, trace.SpanKind.CONSUMER, attributes):
        await asyncio.sleep(1.5)
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"ok"})


if __name__ == "__main__":
    uvicorn.run(app, port=0)
