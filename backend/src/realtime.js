const crypto = require("node:crypto");
const { SESSION_COOKIE, hashStoredToken } = require("./security");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function readCookie(header, name) {
  for (const item of String(header || "").split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0) continue;
    if (item.slice(0, separator).trim() === name) { try { return decodeURIComponent(item.slice(separator + 1).trim()); } catch { return ""; } }
  }
  return "";
}

function frame(opcode, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length <= 65535) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

function attachRealtime(server, { pool, allowedOrigins }) {
  const clients = new Map();
  let listener;
  let heartbeat;

  function send(userId, data) {
    const sockets = clients.get(userId);
    if (!sockets) return;
    const payload = JSON.stringify(data);
    for (const socket of sockets) {
      if (socket.readyState === "open") {
        try { socket.write(frame(0x1, payload)); } catch { socket.destroy(); }
      }
    }
  }

  function remove(userId, socket) {
    const sockets = clients.get(userId);
    if (!sockets) return;
    sockets.delete(socket);
    if (!sockets.size) clients.delete(userId);
  }

  function consume(socket, chunk) {
    socket._wsBuffer = Buffer.concat([socket._wsBuffer || Buffer.alloc(0), chunk]);
    while (socket._wsBuffer.length >= 2) {
      const b0 = socket._wsBuffer[0], b1 = socket._wsBuffer[1];
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      if (!(b0 & 0x80) || (b0 & 0x70) !== 0 || ![0x8,0x9,0xA].includes(opcode)) return socket.destroy();
      let length = b1 & 0x7f, offset = 2;
      if (length === 126) {
        if (socket._wsBuffer.length < 4) return;
        length = socket._wsBuffer.readUInt16BE(2); offset = 4;
      } else if (length === 127) {
        if (socket._wsBuffer.length < 10) return;
        const longLength = socket._wsBuffer.readBigUInt64BE(2);
        if (longLength > 4096n) return socket.destroy();
        length = Number(longLength); offset = 10;
      }
      if (!masked || length > 4096) return socket.destroy();
      if (socket._wsBuffer.length < offset + 4 + length) return;
      const mask = socket._wsBuffer.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.from(socket._wsBuffer.subarray(offset, offset + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      socket._wsBuffer = socket._wsBuffer.subarray(offset + length);
      if (opcode === 0x8) { socket.end(frame(0x8)); return; }
      if (opcode === 0x9) socket.write(frame(0xA, payload));
      if (opcode === 0xA) socket._lastPong = Date.now();
    }
  }

  async function upgrade(req, socket, head) {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname !== "/api/realtime") { socket.destroy(); return; }
    const origin = req.headers.origin || "";
    if (!allowedOrigins.includes(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    const version = req.headers["sec-websocket-version"];
    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    if (!key || Buffer.from(key,"base64").length!==16 || version !== "13" || !token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    let userId,sessionId;
    try {
      const session = await pool.query(
        "SELECT s.id AS session_id,s.user_id FROM linkup.sessions s JOIN linkup.users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.status='active' LIMIT 1",
        [hashStoredToken(token)]
      );
      if (!session.rowCount) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      userId = session.rows[0].user_id;
      sessionId = session.rows[0].session_id;
    } catch {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const existing=clients.get(userId);
    if(existing&&existing.size>=5){socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");socket.destroy();return;}
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
    );
    socket.setNoDelay(true);
    socket.readyState = "open";
    socket._lastPong = Date.now();
    socket._lastAuthCheck = Date.now();
    socket._sessionId = sessionId;
    if (!clients.has(userId)) clients.set(userId, new Set());
    clients.get(userId).add(socket);
    socket.on("data", chunk => consume(socket, chunk));
    socket.on("close", () => remove(userId, socket));
    socket.on("error", () => remove(userId, socket));
    if (head && head.length) consume(socket, head);
  }

  server.on("upgrade", upgrade);

  const ready = pool.connect().then(async client => {
    listener = client;
    listener.on("notification", message => {
      if (message.channel !== "linkup_realtime" || !message.payload) return;
      let event;
      try { event = JSON.parse(message.payload); } catch { return; }
      if (!Array.isArray(event.recipients)) return;
      for (const recipient of event.recipients) send(recipient, event);
    });
    await listener.query("LISTEN linkup_realtime");
    heartbeat = setInterval(() => {
      const now = Date.now();
      for (const [userId, sockets] of clients) {
        for (const socket of sockets) {
          if (now - socket._lastPong > 65000) {
            socket.destroy();
            remove(userId, socket);
          } else {
            if(now-socket._lastAuthCheck>60000){
              socket._lastAuthCheck=now;
              pool.query("SELECT 1 FROM linkup.sessions WHERE id=$1 AND revoked_at IS NULL AND expires_at>now()",[socket._sessionId])
                .then(result=>{if(!result.rowCount){socket.destroy();remove(userId,socket);}})
                .catch(()=>{socket.destroy();remove(userId,socket);});
            }
            try { socket.write(frame(0x9)); } catch { socket.destroy(); }
          }
        }
      }
    }, 30000);
  });

  return ready.then(() => async () => {
    clearInterval(heartbeat);
    server.off("upgrade", upgrade);
    for (const sockets of clients.values()) for (const socket of sockets) socket.end(frame(0x8));
    clients.clear();
    if (listener) {
      try { await listener.query("UNLISTEN linkup_realtime"); } finally { listener.release(); }
    }
  });
}

module.exports = { attachRealtime };
