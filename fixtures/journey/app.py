"""An API and its workers in Python: POST /<case> hands one job over, through the queue the case is named after.

What a worker does with a job is one command in Redis. capture.mjs starts all of this.
"""

import json
import os

import boto3
from celery import Celery
from flask import Flask
from opentelemetry import context, propagate
from redis import Redis

# By itself the library gives up on a list that stays empty for 5 seconds.
redis = Redis.from_url(os.environ["REDIS_URL"], socket_timeout=None)
celery = Celery("jobs", broker=os.environ["CELERY_BROKER"])
api = Flask(__name__)

job = {"id": 42, "to": "ann@example.com"}


def sqs():
    return boto3.client("sqs")


def queue(name):
    return f"{os.environ['SQS_URL']}/{name}"


def handle(job):
    redis.set(f"done:{job['id']}", "yes")


@celery.task
def send_email(job):
    handle(job)


@api.post("/celery")
def with_celery():
    send_email.delay(job)
    return "queued"


@api.post("/redis-list")
def with_list():
    redis.lpush("python-jobs", json.dumps(job))
    return "queued"


@api.post("/redis-list-continued")
def with_list_continued():
    trace = {}
    propagate.inject(trace)
    redis.lpush("python-jobs", json.dumps({**job, "trace": trace}))
    return "queued"


@api.post("/sqs")
def with_sqs():
    sqs().send_message(QueueUrl=queue("python-emails"), MessageBody=json.dumps(job))
    return "queued"


def read_list():
    print("ready", flush=True)
    while True:
        _, text = redis.brpop("python-jobs")
        job = json.loads(text)
        # Without the lines in the API there is no trace in the job, and this changes nothing.
        token = context.attach(propagate.extract(job.get("trace", {})))
        try:
            handle(job)
        finally:
            context.detach(token)


def read_sqs():
    client = sqs()
    print("ready", flush=True)
    while True:
        found = client.receive_message(QueueUrl=queue("python-emails"), WaitTimeSeconds=1)
        for message in found.get("Messages", []):
            handle(json.loads(message["Body"]))
            client.delete_message(QueueUrl=queue("python-emails"), ReceiptHandle=message["ReceiptHandle"])
