import os
import time

from redis import Redis

url = os.environ.get("REDIS_URL", "redis://localhost:6379")
redis = Redis.from_url(url, decode_responses=True, socket_timeout=None)
redis.ping()  # Without Redis there is nothing to do here, so this fails.
print("waiting for orders", flush=True)

while True:
    _, order = redis.brpop("orders:to-pack")
    print(f"packing order {order}", flush=True)
    time.sleep(1)
    redis.hset(f"order:{order}", "status", "packed")
    print(f"order {order} is packed", flush=True)
