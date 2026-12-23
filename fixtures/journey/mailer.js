// "mailer": the second worker of a chain. It handles what "worker" adds to a list of its own.
const Redis = require("ioredis");
const { readList } = require("./list");

const redis = new Redis(process.env.REDIS_URL);
void readList("mail-jobs", (job) => redis.set(`mailed:${job.id}`, "yes"));
redis.once("ready", () => console.log("ready"));
