const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

const ROUND_MS = 108000;
const COUNTDOWN_SECONDS = 3;
const TICK_MS = 100;

app.use(express.static("public"));

const rooms = new Map();

const VEHICLES = [
  "sportcar",
  "suv",
  "firetruck",
  "tank",
  "crane",
  "plane",
  "helicopter",
  "rocket",
  "racecar"
];

function makeCode() {
  return Math.random().toString(36).substring(2, 6).toUpperCase();
}

function getRoom(code) {
  return rooms.get(String(code || "").toUpperCase());
}

function getPlayers(room) {
  return [...room.players.values()];
}

function getRankedPlayers(room) {
  return getPlayers(room).sort((a, b) => b.progress - a.progress);
}

function getState(room) {
  const ranked = getRankedPlayers(room);

  const remaining = room.status === "racing"
    ? Math.max(0, room.endsAt - Date.now())
    : room.status === "countdown"
      ? ROUND_MS
      : room.status === "finished"
        ? 0
        : ROUND_MS;

  return {
    code: room.code,
    status: room.status,
    remaining,
    countdown: room.status === "countdown"
      ? Math.max(0, Math.ceil((room.countdownEndsAt - Date.now()) / 1000))
      : 0,
    players: ranked.map((player, index) => ({
      id: player.id,
      name: player.name,
      color: player.color,
      carId: player.carId,
      vehicle: player.vehicle,
      progress: player.progress,
      power: player.power,
      db: player.db,
      place: index + 1
    })),
    winners: room.winners
  };
}

function broadcastState(room) {
  io.to(room.code).emit("state", getState(room));
}

function finishRace(room) {
  if (room.status !== "racing") return;

  room.status = "finished";
  room.winners = getRankedPlayers(room)
    .slice(0, 3)
    .map((player, index) => ({
      place: index + 1,
      id: player.id,
      name: player.name,
      color: player.color,
      vehicle: player.vehicle,
      progress: player.progress
    }));

  if (room.timer) {
    clearInterval(room.timer);
    room.timer = null;
  }

  broadcastState(room);
}

function startRace(room) {
  if (!room || room.status !== "lobby") return;

  room.status = "countdown";
  room.countdownEndsAt = Date.now() + COUNTDOWN_SECONDS * 1000;

  broadcastState(room);

  setTimeout(() => {
    if (!rooms.has(room.code) || room.status !== "countdown") return;

    room.status = "racing";
    room.startedAt = Date.now();
    room.endsAt = room.startedAt + ROUND_MS;
    room.lastTick = room.startedAt;

    broadcastState(room);

    room.timer = setInterval(() => {
      if (room.status !== "racing") return;

      const now = Date.now();
      const dt = Math.min((now - room.lastTick) / 1000, 0.5);
      room.lastTick = now;

      for (const player of room.players.values()) {
        // Базовое движение + ускорение от голоса.
        const speed = 0.0045 + 0.0065 * player.power;
        player.progress = Math.min(1, player.progress + speed * dt);
      }

      if (now >= room.endsAt) {
        finishRace(room);
      } else {
        broadcastState(room);
      }
    }, TICK_MS);
  }, COUNTDOWN_SECONDS * 1000);
}

function createRoom(hostSocket) {
  let code;

  do {
    code = makeCode();
  } while (rooms.has(code));

  const room = {
    code,
    hostId: hostSocket.id,
    players: new Map(),
    status: "lobby",
    countdownEndsAt: 0,
    startedAt: 0,
    endsAt: 0,
    lastTick: 0,
    timer: null,
    winners: []
  };

  rooms.set(code, room);
  hostSocket.join(code);
  hostSocket.data.roomCode = code;
  hostSocket.data.role = "host";

  return room;
}

io.on("connection", (socket) => {
  console.log("Подключился:", socket.id);

  // Создание комнаты ведущим.
  socket.on("create-room", (callback) => {
    const room = createRoom(socket);

    const host = socket.handshake.headers.host || "";
    const protocol = socket.handshake.headers["x-forwarded-proto"] || "https";
    const joinUrl = `${protocol}://${host}/join.html?room=${room.code}`;

    if (typeof callback === "function") {
      callback({
        ok: true,
        code: room.code,
        joinUrl
      });
    }

    broadcastState(room);
  });

  // Подключение игрока.
  socket.on("join-room", (data = {}, callback) => {
    const code = String(data.code || "").trim().toUpperCase();
    const name = String(data.name || "").trim().slice(0, 18);
    const vehicle = String(data.vehicle || "sportcar");

    const room = getRoom(code);

    if (!room) {
      return callback?.({
        ok: false,
        error: "Комната не найдена."
      });
    }

    if (room.status !== "lobby") {
      return callback?.({
        ok: false,
        error: "Гонка уже началась."
      });
    }

    if (!name) {
      return callback?.({
        ok: false,
        error: "Введите имя игрока."
      });
    }

    if (!VEHICLES.includes(vehicle)) {
      return callback?.({
        ok: false,
        error: "Неизвестный транспорт."
      });
    }

    const colors = [
      "#00e5ff",
      "#ff3cac",
      "#ffe600",
      "#8cff00",
      "#ff7a00",
      "#b388ff",
      "#00ff99",
      "#ff4d4d",
      "#ffffff"
    ];

    const player = {
      id: socket.id,
      name,
      color: colors[room.players.size % colors.length],
      carId: vehicle,
      vehicle,
      progress: 0,
      power: 0,
      db: 0
    };

    room.players.set(socket.id, player);

    socket.join(code);
    socket.data.roomCode = code;
    socket.data.role = "player";

    callback?.({
      ok: true,
      player: {
        id: player.id,
        name: player.name,
        color: player.color,
        carId: player.carId,
        vehicle: player.vehicle
      }
    });

    broadcastState(room);
  });

  // Получение громкости микрофона.
  socket.on("power", (data) => {
    const room = getRoom(socket.data.roomCode);
    if (!room || socket.data.role !== "player") return;

    const player = room.players.get(socket.id);
    if (!player) return;

    let power = 0;
    let db = 0;

    if (typeof data === "number") {
      power = data;
    } else if (data && typeof data === "object") {
      power = Number(data.power) || 0;
      db = Number(data.db) || 0;
    }

    power = Math.max(0, Math.min(1, power));
    db = Math.max(0, Math.min(120, db));

    player.db = db;

    if (room.status === "racing") {
      player.power = power;
    } else {
      player.power = 0;
    }
  });

  // Запуск гонки ведущим.
  socket.on("start-race", () => {
    const room = getRoom(socket.data.roomCode);

    if (!room || room.hostId !== socket.id) return;

    startRace(room);
  });

  // Начать новый раунд.
  socket.on("new-round", () => {
    const room = getRoom(socket.data.roomCode);

    if (!room || room.hostId !== socket.id) return;

    if (room.timer) {
      clearInterval(room.timer);
      room.timer = null;
    }

    room.status = "lobby";
    room.countdownEndsAt = 0;
    room.startedAt = 0;
    room.endsAt = 0;
    room.lastTick = 0;
    room.winners = [];

    for (const player of room.players.values()) {
      player.progress = 0;
      player.power = 0;
      player.db = 0;
    }

    broadcastState(room);
  });

  // Отключение игрока или ведущего.
  socket.on("disconnect", () => {
    const room = getRoom(socket.data.roomCode);
    if (!room) return;

    if (room.hostId === socket.id) {
      if (room.timer) {
        clearInterval(room.timer);
      }

      io.to(room.code).emit("room-closed");
      rooms.delete(room.code);

      console.log("Комната закрыта:", room.code);
      return;
    }

    room.players.delete(socket.id);
    broadcastState(room);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});
