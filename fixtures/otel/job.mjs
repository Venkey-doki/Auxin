// job.js as an ES module.
import http from "node:http";
import "node:net";
import { SpanKind, trace } from "@opentelemetry/api";

http
  .createServer((_req, res) => {
    const attributes = { "messaging.destination.name": "videos", "app.password": "hunter2" };
    trace.getTracer("auxin-fixture").startActiveSpan("resize video", { kind: SpanKind.CONSUMER, attributes }, (span) =>
      setTimeout(() => {
        span.end();
        res.end("ok");
      }, 1500),
    );
  })
  .listen(0, "127.0.0.1", function () {
    console.log(`ready 127.0.0.1:${this.address().port}`);
  });

// OpenTelemetry's `register` file sends the last spans on SIGTERM, but keeps this running.
process.once("SIGTERM", () => setTimeout(process.exit, 1000));
