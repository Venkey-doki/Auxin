import json

from fastapi import FastAPI
from langfuse import get_client, observe
from langfuse.openai import OpenAI

app = FastAPI()
langfuse = get_client()  # Sets the SDK up before the first request.
client = OpenAI()  # Reads OPENAI_API_KEY.
ORDERS = {"1042": "packed, leaves the warehouse tomorrow"}

# How the model knows that there is a tool, and what it takes.
TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "find_order",
            "description": "Says where an order is.",
            "parameters": {
                "type": "object",
                "properties": {"order_id": {"type": "string"}},
                "required": ["order_id"],
            },
        },
    }
]


@observe(as_type="tool")
def find_order(order_id: str) -> str:
    return ORDERS.get(order_id, "There is no such order")


@observe(as_type="agent")
def support_agent(question: str) -> str:
    messages = [{"role": "user", "content": question}]
    for _ in range(5):  # So that it can't go on asking, and costing, forever.
        answer = client.chat.completions.create(
            model="gpt-4o-mini", messages=messages, tools=TOOLS
        )
        message = answer.choices[0].message
        if not message.tool_calls:
            return message.content
        messages.append(message)
        for call in message.tool_calls:
            result = find_order(**json.loads(call.function.arguments))
            # The id says which of the model's calls this answers.
            messages.append(
                {"role": "tool", "tool_call_id": call.id, "content": result}
            )
    return "I couldn't find that out."


@app.post("/ask")
def ask(body: dict) -> dict:
    return {"answer": support_agent(body["question"])}
