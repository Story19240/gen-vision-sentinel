#!/usr/bin/env python3
"""Small dependency-free gateway for the unified sentinel UI."""

import argparse
import http.client
import json
import mimetypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent

STATIC_FILES = {
    "/": "web/overview.html",
    "/index.html": "web/overview.html",
    "/spark": "spark/src/monitor_studio.html",
    "/spark/": "spark/src/monitor_studio.html",
    "/water": "water/src/test/monitor_studio.html",
    "/water/": "water/src/test/monitor_studio.html",
    "/admin/spark": "spark/src/admin_studio.html",
    "/admin/spark/": "spark/src/admin_studio.html",
    "/admin/water": "water/src/test/admin_studio.html",
    "/admin/water/": "water/src/test/admin_studio.html",
    "/assets/sentinel.css": "web/assets/sentinel.css",
    "/assets/monitor.js": "web/assets/monitor.js",
    "/assets/admin.css": "web/assets/admin.css",
    "/assets/overview.js": "web/assets/overview.js",
    "/assets/admin-spark.js": "web/assets/admin-spark.js",
    "/assets/admin-water.js": "web/assets/admin-water.js",
}


def parse_upstream(value):
    host, separator, port = value.rpartition(":")
    if not separator or not host or not port:
        raise argparse.ArgumentTypeError("upstream must be HOST:PORT")
    try:
        parsed_port = int(port)
    except ValueError as error:
        raise argparse.ArgumentTypeError("upstream port must be an integer") from error
    if not 1 <= parsed_port <= 65535:
        raise argparse.ArgumentTypeError("upstream port is out of range")
    return host, parsed_port


class SentinelGateway(BaseHTTPRequestHandler):
    server_version = "SentinelGateway/1.0"
    protocol_version = "HTTP/1.1"

    def do_HEAD(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._route(send_body=False)

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._route(send_body=True)

    def _route(self, send_body: bool) -> None:
        request = urlsplit(self.path)
        path = request.path
        if path == "/healthz":
            self._send_bytes(
                b'{"status":"ok"}\n',
                "application/json; charset=utf-8",
                send_body=send_body,
            )
            return
        if path in STATIC_FILES:
            self._send_file(STATIC_FILES[path], send_body)
            return

        proxy = self._proxy_target(path)
        if proxy is None:
            self._send_bytes(b"not found\n", "text/plain; charset=utf-8", status=404, send_body=send_body)
            return

        service, upstream_path = proxy
        host, port = self.server.upstreams[service]
        target = upstream_path
        if request.query:
            target += "?" + request.query
        self._proxy(host, port, target, send_body)

    def _proxy_target(self, path):
        for service in ("spark", "water"):
            prefix = f"/{service}"
            if path == prefix or path.startswith(prefix + "/"):
                suffix = path[len(prefix) :] or "/"
                if (
                    suffix == "/video_feed"
                    or suffix.startswith("/api/")
                    or suffix.startswith("/recordings/")
                ):
                    return service, suffix
        return None

    def _send_file(self, relative_path: str, send_body: bool) -> None:
        target = (ROOT / relative_path).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            self._send_bytes(b"page not found\n", "text/plain; charset=utf-8", status=404, send_body=send_body)
            return
        if not target.is_file():
            self._send_bytes(b"page not found\n", "text/plain; charset=utf-8", status=404, send_body=send_body)
            return
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if target.suffix == ".js":
            content_type = "text/javascript"
        elif target.suffix == ".css":
            content_type = "text/css"
        self._send_bytes(target.read_bytes(), content_type + "; charset=utf-8", send_body=send_body)

    def _send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = 200,
        send_body: bool = True,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        if send_body:
            self.wfile.write(body)
        self.close_connection = True

    def _proxy(self, host: str, port: int, target: str, send_body: bool) -> None:
        connection = http.client.HTTPConnection(host, port, timeout=5)
        try:
            connection.request("GET", target)
            response = connection.getresponse()
        except (OSError, http.client.HTTPException):
            connection.close()
            body = json.dumps(
                {"status": "error", "msg": "service_offline", "offline": True},
                ensure_ascii=False,
            ).encode("utf-8")
            self._send_bytes(body, "application/json; charset=utf-8", status=503, send_body=send_body)
            return

        content_type = response.getheader("Content-Type", "application/octet-stream")
        cache_control = response.getheader("Cache-Control", "no-store")
        is_stream = content_type.lower().startswith("multipart/x-mixed-replace")
        if not is_stream:
            try:
                body = response.read()
            except (OSError, http.client.HTTPException):
                body = b""
            self.send_response(response.status, response.reason)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            self.send_header("Connection", "close")
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            self.close_connection = True
            connection.close()
            return

        self.send_response(response.status, response.reason)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", cache_control)
        self.send_header("Connection", "close")
        self.end_headers()

        try:
            if send_body:
                while True:
                    chunk = response.read(8192)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            self.close_connection = True
            connection.close()

    def log_message(self, format_string: str, *args: object) -> None:
        print(f"[gateway] {self.address_string()} {format_string % args}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8090)
    parser.add_argument("--spark-upstream", type=parse_upstream, default=("127.0.0.1", 8081))
    parser.add_argument("--water-upstream", type=parse_upstream, default=("127.0.0.1", 8080))
    options = parser.parse_args()

    if not 1 <= options.port <= 65535:
        parser.error("--port must be between 1 and 65535")

    server = ThreadingHTTPServer((options.host, options.port), SentinelGateway)
    server.daemon_threads = True
    server.upstreams = {
        "spark": options.spark_upstream,
        "water": options.water_upstream,
    }
    print(
        f"[gateway] http://{options.host}:{options.port} -> "
        f"spark {options.spark_upstream[0]}:{options.spark_upstream[1]}, "
        f"water {options.water_upstream[0]}:{options.water_upstream[1]}",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
