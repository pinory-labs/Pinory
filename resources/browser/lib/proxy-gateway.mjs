import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

const maxProxyResponseHeaderBytes = 64 * 1024;

export function normalizeCredentialFreeProxy(value) {
  const url = parseProxyUrl(value);
  if (url.username || url.password) throw new Error("proxyServer must not contain credentials; use proxyRef");
  return proxyOrigin(url);
}

export async function resolveAccountProxy(account, env = process.env) {
  if (!account) return { proxyServer: null, gateway: null };
  let raw = account.proxyServer;
  if (account.proxyRef) {
    raw = env[account.proxyRef];
    if (!raw) throw new Error(`proxyRef ${account.proxyRef} is not set; refusing to launch without the configured proxy`);
  }
  if (!raw) return { proxyServer: null, gateway: null };

  const upstream = parseProxyUrl(raw);
  if (!upstream.username && !upstream.password) {
    return { proxyServer: proxyOrigin(upstream), gateway: null };
  }
  if (!account.proxyRef) throw new Error("authenticated proxies must be supplied through proxyRef");
  if (!["http:", "https:"].includes(upstream.protocol)) {
    throw new Error("authenticated proxy gateway supports HTTP and HTTPS upstream proxies only");
  }
  const gateway = await createCredentialGateway(upstream);
  return { proxyServer: gateway.url, gateway };
}

export async function createCredentialGateway(input) {
  const upstream = input instanceof URL ? input : parseProxyUrl(input);
  if (!["http:", "https:"].includes(upstream.protocol)) {
    throw new Error("credential gateway supports HTTP and HTTPS upstream proxies only");
  }
  if (!upstream.username && !upstream.password) throw new Error("credential gateway requires upstream credentials");
  const authorization = basicAuthorization(upstream);
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    void forwardHttpRequest(upstream, authorization, request, response);
  });
  server.on("connect", (request, clientSocket, head) => {
    forwardConnect(upstream, authorization, request, clientSocket, head, sockets);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("clientError", (_error, socket) => {
    if (!socket.destroyed) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });
  server.on("error", () => {});
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("credential gateway did not bind a local TCP port");
  }

  let closed = false;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close() {
      if (closed) return;
      closed = true;
      server.close();
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    }
  };
}

function parseProxyUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error("configured proxy is not a valid URL");
  }
  if (!["http:", "https:", "socks4:", "socks5:"].includes(url.protocol)) {
    throw new Error("proxy protocol must be http, https, socks4, or socks5");
  }
  if (!url.hostname || !["", "/"].includes(url.pathname) || url.search || url.hash) {
    throw new Error("proxy URL must contain only scheme, host, port, and optional credentials");
  }
  return url;
}

function proxyOrigin(url) {
  const host = url.hostname.includes(":") ? `[${url.hostname}]` : url.hostname;
  return `${url.protocol}//${host}${url.port ? `:${url.port}` : ""}`;
}

function basicAuthorization(url) {
  let username;
  let password;
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    throw new Error("proxy credentials contain invalid percent encoding");
  }
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

async function forwardHttpRequest(upstream, authorization, request, response) {
  const headers = sanitizeHeaders(request.headers, authorization);
  const requestImpl = upstream.protocol === "https:" ? https.request : http.request;
  const upstreamRequest = requestImpl({
    hostname: upstream.hostname,
    port: proxyPort(upstream),
    method: request.method,
    path: request.url,
    headers,
    ...(upstream.protocol === "https:" ? { servername: upstream.hostname } : {})
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, sanitizeResponseHeaders(upstreamResponse.headers));
    upstreamResponse.pipe(response);
  });
  upstreamRequest.setTimeout(30_000, () => upstreamRequest.destroy(new Error("upstream proxy request timed out")));
  upstreamRequest.on("error", () => {
    if (!response.headersSent) response.writeHead(502, { Connection: "close" });
    response.end("Proxy gateway upstream request failed");
  });
  request.on("aborted", () => upstreamRequest.destroy());
  request.pipe(upstreamRequest);
}

function forwardConnect(upstream, authorization, request, clientSocket, head, sockets) {
  if (!request.url || /[\r\n]/.test(request.url)) {
    clientSocket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return;
  }
  const upstreamSocket = upstream.protocol === "https:"
    ? tls.connect({ host: upstream.hostname, port: proxyPort(upstream), servername: upstream.hostname })
    : net.connect({ host: upstream.hostname, port: proxyPort(upstream) });
  sockets.add(upstreamSocket);
  upstreamSocket.setTimeout(30_000, () => upstreamSocket.destroy());
  upstreamSocket.once("close", () => sockets.delete(upstreamSocket));
  upstreamSocket.once("error", () => {
    if (!clientSocket.destroyed) clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
  });
  clientSocket.once("error", () => upstreamSocket.destroy());
  const sendConnect = () => {
    upstreamSocket.write(
      `CONNECT ${request.url} HTTP/1.1\r\nHost: ${request.url}\r\nProxy-Authorization: ${authorization}\r\nProxy-Connection: keep-alive\r\n\r\n`
    );
  };
  if (upstream.protocol === "https:") upstreamSocket.once("secureConnect", sendConnect);
  else upstreamSocket.once("connect", sendConnect);

  let buffered = Buffer.alloc(0);
  const onData = (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    if (buffered.length > maxProxyResponseHeaderBytes) {
      upstreamSocket.destroy();
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      return;
    }
    const boundary = buffered.indexOf("\r\n\r\n");
    if (boundary < 0) return;
    upstreamSocket.off("data", onData);
    const header = buffered.subarray(0, boundary + 4).toString("latin1");
    const status = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/i.exec(header)?.[1];
    if (!status || Number(status) < 200 || Number(status) >= 300) {
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      upstreamSocket.destroy();
      return;
    }
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    const remainder = buffered.subarray(boundary + 4);
    if (remainder.length) clientSocket.write(remainder);
    if (head?.length) upstreamSocket.write(head);
    clientSocket.pipe(upstreamSocket);
    upstreamSocket.pipe(clientSocket);
  };
  upstreamSocket.on("data", onData);
}

function sanitizeHeaders(headers, authorization) {
  const result = { ...headers, "proxy-authorization": authorization };
  delete result["proxy-connection"];
  delete result.connection;
  return result;
}

function sanitizeResponseHeaders(headers) {
  const result = { ...headers };
  delete result["proxy-authenticate"];
  delete result["proxy-authorization"];
  delete result["proxy-connection"];
  return result;
}

function proxyPort(url) {
  return Number(url.port || (url.protocol === "https:" ? 443 : 80));
}
