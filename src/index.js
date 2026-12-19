import { DurableObject } from "cloudflare:workers";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CHARACTER_IDS = new Set(["fairy","tickler","minstrel","baron","papkan","underlord","brita","oracle","don"]);
function makeCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => CODE_CHARS[b % CODE_CHARS.length]).join("");
}
function cleanName(value) {
  return String(value || "Игрок").trim().slice(0, 20) || "Игрок";
}
function cleanNickname(value) {
  const name = String(value || "").trim();
  if (name.length < 2 || name.length > 20 || !/^[\p{L}\p{N}_ -]+$/u.test(name)) return null;
  return name;
}
function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}
function validPlayerId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(value);
}
function isAdultDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const dob = new Date(value + "T00:00:00.000Z");
  if (Number.isNaN(dob.getTime()) || dob.toISOString().slice(0, 10) !== value) return false;
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday = now.getUTCMonth() < dob.getUTCMonth() ||
    (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() < dob.getUTCDate());
  if (beforeBirthday) age--;
  return dob.getTime() <= now.getTime() && age >= 18;
}
function defaultProfile(nickname) {
  return {
    nickname,
    adultVerified: true,
    tournamentWins: 0,
    gamesWon: 0,
    gamesLost: 0,
    favoriteCharacter: null,
    createdAt: Date.now()
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/profile" && request.method === "GET") {
      const playerId = url.searchParams.get("playerId") || "";
      if (!validPlayerId(playerId)) return json({ error: "Некорректный ID игрока" }, 400);
      const stub = env.PROFILES.get(env.PROFILES.idFromName(playerId));
      return stub.fetch("https://profile.internal/profile");
    }

    if (url.pathname === "/api/profile" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Некорректный запрос" }, 400); }
      if (!validPlayerId(body.playerId)) return json({ error: "Некорректный ID игрока" }, 400);
      const nickname = cleanNickname(body.nickname);
      if (!nickname) return json({ error: "Ник должен содержать 2–20 символов: буквы, цифры, пробел, дефис или подчёркивание." }, 400);
      const stub = env.PROFILES.get(env.PROFILES.idFromName(body.playerId));
      return stub.fetch("https://profile.internal/profile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nickname, birthDate: body.birthDate })
      });
    }

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Некорректный запрос" }, 400); }
      const playerId = String(body.playerId || "").slice(0, 80);
      const characterId = String(body.characterId || "");
      if (!CHARACTER_IDS.has(characterId)) return json({ error: "Выбери персонажа перед созданием комнаты." }, 400);
      if (!validPlayerId(playerId)) return json({ error: "Не найден ID игрока" }, 400);
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeCode();
        const id = env.ROOMS.idFromName(code);
        const stub = env.ROOMS.get(id);
        const init = await stub.fetch("https://room.internal/init", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ playerId, name: cleanName(body.name), mode: body.mode, characterId })
        });
        if (init.status === 201) return json({ code }, 201);
      }
      return json({ error: "Не удалось подобрать свободный код. Попробуй ещё раз." }, 503);
    }
    const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{4,6})\/ws$/i);
    if (match) {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "Для этого адреса требуется WebSocket" }, 426);
      }
      const code = match[1].toUpperCase();
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

export class Profile extends DurableObject {
  async fetch(request) {
    if (request.method === "GET") {
      const profile = await this.ctx.storage.get("profile");
      return profile ? json({ exists: true, profile }) : json({ exists: false });
    }
    if (request.method !== "POST") return json({ error: "Метод не поддерживается" }, 405);
    let body;
    try { body = await request.json(); } catch { return json({ error: "Некорректный запрос" }, 400); }
    const existing = await this.ctx.storage.get("profile");
    if (existing) {
      existing.nickname = body.nickname;
      await this.ctx.storage.put("profile", existing);
      return json({ exists: true, profile: existing });
    }
    if (!isAdultDate(body.birthDate)) {
      return json({ error: "Для регистрации необходимо подтвердить, что тебе исполнилось 18 лет." }, 403);
    }
    const profile = defaultProfile(body.nickname);
    await this.ctx.storage.put("profile", profile);
    return json({ exists: true, profile }, 201);
  }
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/init" && request.method === "POST") {
      const existing = await this.ctx.storage.get("room");
      if (existing) return json({ error: "Комната уже существует" }, 409);
      const body = await request.json();
      const mode = body.mode === "quick" ? "quick" : "standard";
      const room = {
        createdAt: Date.now(),
        mode,
        maxPlayers: mode === "quick" ? 2 : 6,
        players: [{ id: String(body.playerId).slice(0, 80), name: cleanName(body.name), characterId, ready: false }]
      };
      await this.ctx.storage.put("room", room);
      return json({ ok: true }, 201);
    }

    const playerId = url.searchParams.get("playerId") || "";
    const name = cleanName(url.searchParams.get("name"));
    const characterId = url.searchParams.get("characterId") || "";
    if (!playerId) return json({ error: "Не указан ID игрока" }, 400);
    if (!CHARACTER_IDS.has(characterId)) return json({ error: "Выбери персонажа перед входом в комнату." }, 400);
    const room = await this.ctx.storage.get("room");
    if (!room) return json({ error: "Комната не найдена. Проверь код приглашения." }, 404);

    const existingIndex = room.players.findIndex(p => p.id === playerId);
    if (existingIndex < 0 && room.players.length >= (room.maxPlayers || 6)) {
      return json({ error: `Комната заполнена (максимум ${room.maxPlayers || 6} игрока/игроков).` }, 409);
    }

    if (room.players.some(p => p.id !== playerId && p.characterId === characterId)) {
      return json({ error: "Этот персонаж уже выбран другим игроком. Вернись и выбери другого мага." }, 409);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ playerId });
    if (existingIndex >= 0) {
      room.players[existingIndex].name = name;
      room.players[existingIndex].characterId = characterId;
    } else {
      room.players.push({ id: playerId, name, characterId, ready: false });
    }
    await this.ctx.storage.put("room", room);
    this.broadcast(room);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let data;
    try { data = JSON.parse(message); } catch { return; }
    const attachment = ws.deserializeAttachment() || {};
    const room = await this.ctx.storage.get("room");
    if (!room) return;
    if (data.type === "ready") {
      const player = room.players.find(p => p.id === attachment.playerId);
      if (player) {
        player.ready = !!data.ready;
        await this.ctx.storage.put("room", room);
        this.broadcast(room);
      }
    }
  }

  async webSocketClose(ws) { await this.removeSocketPlayer(ws); }
  async webSocketError(ws) { await this.removeSocketPlayer(ws); }
  async removeSocketPlayer(ws) {
    const attachment = ws.deserializeAttachment() || {};
    const id = attachment.playerId;
    if (!id) return;
    const room = await this.ctx.storage.get("room");
    if (!room) return;
    const stillConnected = this.ctx.getWebSockets().some(s => {
      if (s === ws) return false;
      return (s.deserializeAttachment() || {}).playerId === id;
    });
    if (!stillConnected) {
      room.players = room.players.filter(p => p.id !== id);
      await this.ctx.storage.put("room", room);
      this.broadcast(room);
    }
  }

  broadcast(room) {
    const message = JSON.stringify({ type: "state", players: room.players, mode: room.mode || "standard", maxPlayers: room.maxPlayers || 6 });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(message); } catch {}
    }
  }
}
