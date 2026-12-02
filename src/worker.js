import { DurableObject } from "cloudflare:workers";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Định tuyến kết nối WebSocket cho PC và Điện thoại
    if (url.pathname === "/ws") {
      const upgradeHeader = request.headers.get("Upgrade");
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
        return new Response("Yêu cầu giao thức WebSocket", { status: 426 });
      }

      const session = (url.searchParams.get("session") || "").toLowerCase();
      const role = url.searchParams.get("role");

      if (!/^cosmo-[a-z0-9]{4,12}$/.test(session)) {
        return new Response("Mã phiên không hợp lệ", { status: 400 });
      }
      if (role !== "pc" && role !== "phone") {
        return new Response("Vai trò kết nối không hợp lệ", { status: 400 });
      }

      const roomId = env.SESSION_RELAY.idFromName(session);
      const roomStub = env.SESSION_RELAY.get(roomId);
      return roomStub.fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};

export class SessionRelay extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get("role");

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [role]);

    if (role === "phone") {
      const phones = this.ctx.getWebSockets("phone");
      if (phones.length > 1) {
        server.send(JSON.stringify({
          type: "error",
          message: "Phiên này đang có điện thoại khác điều khiển!"
        }));
        server.close(4002, "Session locked");
        return new Response(null, { status: 101, webSocket: client });
      }
      this.broadcastToRole("pc", { type: "status", phoneConnected: true });
    }

    if (role === "pc") {
      const pcs = this.ctx.getWebSockets("pc");
      for (const oldPc of pcs) {
        if (oldPc !== server) {
          try { oldPc.close(4001, "Replaced by new PC session"); } catch (_) {}
        }
      }
      const hasPhone = this.ctx.getWebSockets("phone").length > 0;
      server.send(JSON.stringify({ type: "status", phoneConnected: hasPhone }));
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const tags = this.ctx.getTags(ws);
    if (tags.includes("phone")) {
      for (const pc of this.ctx.getWebSockets("pc")) {
        try { pc.send(message); } catch (_) {}
      }
    } else if (tags.includes("pc")) {
      for (const phone of this.ctx.getWebSockets("phone")) {
        try { phone.send(message); } catch (_) {}
      }
    }
  }

  async webSocketClose(ws) {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    this.handleDisconnect(ws);
  }

  handleDisconnect(ws) {
    const tags = this.ctx.getTags(ws);
    if (tags.includes("phone")) {
      this.broadcastToRole("pc", { type: "joy", v: 0, w: 0 });
      this.broadcastToRole("pc", { type: "status", phoneConnected: false });
    }
  }

  broadcastToRole(targetRole, payloadObj) {
    const data = JSON.stringify(payloadObj);
    for (const sock of this.ctx.getWebSockets(targetRole)) {
      try { sock.send(data); } catch (_) {}
    }
  }
}
