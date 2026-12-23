// A Redis list as a queue between services, with the lines Auxin shows for it.
const { context, propagation } = require("@opentelemetry/api");
const Redis = require("ioredis");

exports.addWithTrace = async (redis, list, job) => {
  const trace = {};
  propagation.inject(context.active(), trace);
  await redis.lpush(list, JSON.stringify({ ...job, trace }));
};

exports.readList = async (list, handle) => {
  const reader = new Redis(process.env.REDIS_URL);
  for (;;) {
    const [, text] = await reader.brpop(list, 0);
    const job = JSON.parse(text);
    // Without the lines above there is no trace in the job, and this changes nothing.
    await context.with(propagation.extract(context.active(), job.trace), () => handle(job));
  }
};
