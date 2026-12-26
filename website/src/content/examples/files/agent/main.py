import time

from fastapi import FastAPI
from langfuse import get_client, observe

app = FastAPI()
langfuse = get_client()
ORDERS = {"1042": "packed, leaves the warehouse tomorrow"}


@observe(as_type="tool")
def find_order(order_id: str) -> str:
    time.sleep(0.05)
    return ORDERS.get(order_id, "unknown")


@observe(as_type="generation")
def ask_model(messages: list[dict]) -> str:
    """Stands in for a real model: no key, no bill."""
    time.sleep(0.6)
    last = messages[-1]
    if last["role"] == "tool":
        answer, used = f"Your order is {last['content']}.", (180, 16)
    else:
        answer, used = "find_order(1042)", (120, 9)
    langfuse.update_current_generation(
        model="stand-in-1",
        usage_details={"input": used[0], "output": used[1]},
    )
    return answer


@observe(as_type="agent")
def support_agent(question: str) -> str:
    messages = [{"role": "user", "content": question}]
    call = ask_model(messages)
    result = find_order(call.removeprefix("find_order(").removesuffix(")"))
    messages.append({"role": "assistant", "content": call})
    messages.append({"role": "tool", "content": result})
    return ask_model(messages)


@app.post("/ask")
def ask(body: dict) -> dict:
    return {"answer": support_agent(body["question"])}
