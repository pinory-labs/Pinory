"""Standard-library-only HTTP backend. No Node glue and no MCP for UI data."""
import json
import os
import threading
import time
import tempfile
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

data = Path(json.loads(os.environ["PINORY_DATA_DIRS"])["default"])
data.mkdir(parents=True, exist_ok=True)
counter = data / "starts.txt"
counter.write_text(str(int(counter.read_text()) + 1 if counter.exists() else 1))


def call_host(method, value, context=None):
    headers = {"Authorization": "Bearer " + os.environ["PINORY_HOST_TOKEN"],
               "Content-Type": "application/json"}
    if context:
        headers["X-Pinory-Context"] = context
    request = urllib.request.Request(os.environ["PINORY_HOST_URL"] + "/v1/call/" + method,
                                     data=json.dumps(value).encode(), headers=headers)
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)["result"]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, value, status=200):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/state":
            self.reply({"pid": os.getpid(), "starts": int(counter.read_text()), "cwd": os.getcwd()})
        elif self.path == "/host":
            headers = {"Authorization": "Bearer " + os.environ["PINORY_HOST_TOKEN"]}
            context = self.headers.get("X-Pinory-Context")
            if context:
                headers["X-Pinory-Context"] = context
            request = urllib.request.Request(os.environ["PINORY_HOST_URL"] + "/v1/context", headers=headers)
            with urllib.request.urlopen(request, timeout=10) as response:
                self.reply(json.load(response))
        elif self.path == "/stream":
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.end_headers()
            self.wfile.write(b'{"part":1}\n')
            self.wfile.flush()
            time.sleep(0.6)
            self.wfile.write(b'{"part":2}\n')
        elif self.path == "/crash":
            self.reply({"stopping": True})
            threading.Timer(0.05, lambda: os._exit(7)).start()
        else:
            self.reply({"error": "Not found"}, 404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        if length > 1024 * 1024:
            self.reply({"error": "Request too large"}, 413)
            return
        body = self.rfile.read(length)
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            chunks = []
            while True:
                size = int(self.rfile.readline(128).split(b";", 1)[0], 16)
                if not size:
                    while self.rfile.readline(8192).strip():
                        pass
                    break
                length += size
                if length > 1024 * 1024:
                    self.reply({"error": "Request too large"}, 413)
                    return
                chunks.append(self.rfile.read(size))
                if self.rfile.read(2) != b"\r\n":
                    self.reply({"error": "Invalid framing"}, 400)
                    return
            body = b"".join(chunks)
        value = json.loads(body or b"{}")
        if self.path == "/calculate":
            self.reply({"totalCents": value["quantity"] * value["unitPriceCents"]})
        elif self.path == "/background/register":
            call_host("background.schedule", {"serviceId": "refresh", "planId": "sample",
                      "dueAt": int(time.time() * 1000), "payload": {}},
                      self.headers.get("X-Pinory-Context"))
            self.reply({})
        elif self.path == "/background/run":
            # The host wakes this callback; no polling thread stays resident.
            payload = json.dumps({"executionId": value["executionId"],
                                  "updatedAt": int(time.time() * 1000)})
            tmp = tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=data, prefix=".latest-run-", delete=False)
            temporary = Path(tmp.name)
            try:
                with tmp:
                    tmp.write(payload)
                temporary.replace(data / "latest-run.json")
            finally:
                temporary.unlink(missing_ok=True)
            self.reply({"nextRunAt": int(time.time() * 1000) + 300_000})
        else:
            self.reply({"error": "Not found"}, 404)


server = ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PINORY_PORT", "0"))), Handler)
print("PINORY_READY " + json.dumps({"port": server.server_port}), flush=True)
server.serve_forever()
