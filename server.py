"""FastAPI, stateless Streamable HTTP MCP and the NiceGUI web application."""

import asyncio
import json
import os
import re
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from mcp.server.lowlevel import Server
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.types import Tool
from pydantic import ValidationError
from starlette.routing import Route

from commerce import TOOLS, RuleError
from service import Duplicate, Limited, Unauthorized, check_origin, store

mcp = Server("twiggy-genie", version="2.0.0")
manager = StreamableHTTPSessionManager(
    mcp, json_response=True, stateless=True, max_request_body_size=24576
)
schemas = [
    Tool(
        name=name,
        description=description,
        inputSchema=args.model_json_schema(),
        outputSchema=out.model_json_schema(),
    )
    for name, (args, out, description) in TOOLS.items()
]


@mcp.list_tools()
async def list_tools():
    return schemas


@mcp.call_tool()
async def call_tool(name, arguments):
    token = mcp.request_context.request.state.token
    return store.request(token, "tools/" + name, arguments)


@asynccontextmanager
async def lifespan(app):
    async with manager.run():
        yield


app = FastAPI(lifespan=lifespan, title="Twiggy Genie", version="2.0.0")


def error_response(exc):
    status = (
        401
        if isinstance(exc, Unauthorized)
        else 409
        if isinstance(exc, Duplicate)
        else 429
        if isinstance(exc, Limited)
        else 400
    )
    message = str(exc) if isinstance(exc, RuleError) else "Invalid request. Check your fields."
    return JSONResponse(
        {"error": message},
        status_code=status,
        headers={"WWW-Authenticate": "Bearer"} if status == 401 else {},
    )


@app.exception_handler(RuleError)
@app.exception_handler(ValidationError)
@app.exception_handler(RequestValidationError)
async def on_error(request, exc):
    return error_response(exc)


def bearer(request):
    kind, _, value = request.headers.get("authorization", "").partition(" ")
    return value.strip() if kind.lower() == "bearer" else ""


class Transport:
    async def __call__(self, scope, receive, send):
        token = bearer(Request(scope))
        try:
            store.authenticate(token)
        except Unauthorized as exc:
            return await error_response(exc)(scope, receive, send)
        scope.setdefault("state", {})["token"] = token
        await manager.handle_request(scope, receive, send)


app.router.routes.append(Route("/mcp", Transport(), methods=["POST"]))


@app.get("/mcp", include_in_schema=False)
async def mcp_info():
    return JSONResponse(
        {"error": "Connect with a Streamable HTTP MCP client using POST and a bearer token."},
        405,
        headers={"Allow": "POST"},
    )


@app.get("/health")
async def health():
    return {
        "ok": True,
        "runtime": "python",
        "tools": len(TOOLS),
        "profile_recovery": store.recovery is not None,
    }


@app.post("/api/signup")
@app.post("/api/login")
@app.post("/api/eval/token")
async def account(request: Request, body: dict):
    client = request.client.host if request.client else "local"
    return await asyncio.to_thread(store.account, request.url.path[5:], body, client)


@app.get("/api/state")
async def get_state(request: Request):
    return store.request(bearer(request), "state")


@app.put("/api/profile")
async def profile(request: Request, body: dict):
    return store.request(bearer(request), "profile", body)


@app.post("/api/logout")
async def logout(request: Request):
    return store.request(bearer(request), "logout")


@app.post("/api/tools/{name}")
async def tool(request: Request, name: str, body: dict | None = None):
    return store.request(bearer(request), "tools/" + name, body or {})


@app.post("/api/group/start")
@app.post("/api/group/end")
@app.post("/api/group/join")
async def group(request: Request, body: dict | None = None):
    return store.request(bearer(request), request.url.path[5:], body or {})


def frame(data):
    return "data: " + json.dumps(data) + "\n\n"


def stream(generator):
    return StreamingResponse(
        generator,
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@app.post("/api/chat")
async def chat(request: Request, body: dict):
    result = store.request(bearer(request), "chat", body)
    if "text/event-stream" not in request.headers.get("accept", ""):
        return result

    async def generate():
        for trace in result["trace"]:
            yield frame({"tool": trace})
        for chunk in re.findall(r"\S+\s*", result["message"].split("\n")[0]):
            yield frame({"chunk": chunk})
            await asyncio.sleep(0.018)
        yield frame({k: result[k] for k in ("kind", "choices", "state") if k in result})

    return stream(generate())


@app.get("/api/events")
async def events(request: Request):
    token = bearer(request)
    store.authenticate(token)

    async def generate():
        previous = None
        while True:
            try:
                snapshot = store.request(token, "state")
            except Unauthorized:
                break
            current = {k: v for k, v in snapshot.items() if k != "snapshot"}
            yield frame(snapshot) if current != previous else ": keepalive\n\n"
            previous = current
            await asyncio.sleep(2)

    return stream(generate())


class OriginGuard:
    """ASGI wrapper also protects the browser WebSocket. Never buffer streamed output."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket") and not check_origin(scope):
            if scope["type"] == "websocket":
                return await send({"type": "websocket.close", "code": 1008})
            return await JSONResponse({"error": "Origin denied"}, 403)(scope, receive, send)
        if scope["type"] == "http" and scope["path"].startswith(("/api/", "/mcp")):
            length = dict(scope["headers"]).get(b"content-length", b"0")
            if not length.isdigit() or int(length) > 24576:
                return await JSONResponse({"error": "Request too large"}, 413)(scope, receive, send)

            async def private(message):
                if message["type"] == "http.response.start":
                    message.setdefault("headers", []).append((b"cache-control", b"no-store"))
                await send(message)

            return await self.app(scope, receive, private)
        await self.app(scope, receive, send)


app.add_middleware(OriginGuard)

if not os.getenv("API_ONLY"):
    from interface import install

    install(app)

if __name__ == "__main__":
    uvicorn.run(
        app, host=os.getenv("HOST", "0.0.0.0"), port=int(os.getenv("PORT", "3000")), access_log=False
    )
