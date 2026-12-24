
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

app.get("/healthz", (req, res) => {
  res.status(200).send("SCREAM RACE 3 OK");
});

const PORT = process.env.PORT || 3000;
const ROUND_MS = 60000;
const MAX_PLAYERS = 150;

const COLORS = [
  "#27d7ff",
  "#ff4d78",
  "#a56bff",
  "#65ed9b",
  "#ffd34a",
  "#ff914d",
  "#ff7bd4",
  "#79bdff"
];

const rooms = new Map();

function makeCode() {
  return crypto.randomInt(100000, 1000000).toString();
}

function createUniqueCode() {
  let code;
  do {
    code = makeCode();
  } while (rooms.has(code));
  return code;
}

function getSnapshot(room) {
  return {
    code: room.code,
    status: room.status,
    remaining: room.remaining,
    players: [...room.players.values()].map(player => ({
      id: player.id,
      name: player.name,
      color: player.color,
      carId: player.carId,
      progress: player.progress,
      power: player.power,
      place: player.place
    })),
    winners: room.winners
  };
}

function broadcast(room) {
  io.to(room.code).emit("state", getSnapshot(room));
}

function stopTimer(room) {
  if (room.timer) {
    clearInterval(room.timer);
    room.timer = null;
  }
}

function resetPlayers(room) {
  for (const player of room.players.values()) {
    player.progress = 0;
    player.power = 0;
    player.place = 0;
  }
}

function finishRace(room) {
  if (room.status !== "racing") return;

  stopTimer(room);

  const sorted = [...room.players.values()]
    .sort((a, b) => b.progress - a.progress);

  room.winners = sorted.slice(0, 3).map((player, index) => ({
    place: index + 1,
    id: player.id,
    name: player.name,
    color: player.color,
    carId: player.carId,
    progress: Math.round(player.progress * 100)
  }));

  sorted.forEach((player, index) => {
    player.place = index + 1;
  });

  room.status = "finished";
  room.remaining = 0;

  broadcast(room);
}

io.on("connection", socket => {

  socket.on("create-room", (data, callback) => {
    const code = createUniqueCode();

    const room = {
      code,
      host: socket.id,
      players: new Map(),
      status: "lobby",
      remaining: ROUND_MS,
      timer: null,
      winners: []
    };

    rooms.set(code, room);
    socket.data.room = code;
    socket.data.isHost = true;
    socket.join(code);

    if (typeof callback === "function") {
      callback({
        ok: true,
        code,
        joinUrl: `/join.html?room=${code}`
      });
    }

    broadcast(room);
  });

  socket.on("join-room", (data, callback) => {
    const code = String(data?.code || "").trim().toUpperCase();
    const name = String(data?.name || "Гонщик").trim().slice(0, 18) || "Гонщик";

    const room = rooms.get(code);

    if (!room) {
      return callback?.({
        ok: false,
        error: "Комната не найдена. Проверьте код."
      });
    }

    if (room.status !== "lobby") {
      return callback?.({
        ok: false,
        error: "Гонка уже началась. Подождите следующего заезда."
      });
    }

    if (room.players.size >= MAX_PLAYERS) {
      return callback?.({
        ok: false,
        error: "В комнате уже 150 участников."
      });
    }

    const player = {
      id: socket.id,
      name,
      color: COLORS[room.players.size % COLORS.length],
      carId: room.players.size % 8,
      progress: 0,
      power: 0,
      place: 0
    };

    room.players.set(socket.id, player);

    socket.data.room = code;
    socket.data.isHost = false;
    socket.join(code);

    callback?.({
      ok: true,
      player: {
        id: player.id,
        name: player.name,
        color: player.color,
        carId: player.carId
      }
    });

    broadcast(room);
  });

  socket.on("power", value => {
    const room = rooms.get(socket.data.room);
    const player = room?.players.get(socket.id);

    if (!room || !player || room.status !== "racing") return;

    player.power = Math.max(0, Math.min(1, Number(value) || 0));
  });

  socket.on("start-race", () => {
    const room = [...rooms.values()].find(item => item.host === socket.id);

    if (!room || room.status !== "lobby" || room.players.size === 0) return;

    stopTimer(room);
    resetPlayers(room);

    room.status = "racing";
    room.remaining = ROUND_MS;
    room.winners = [];

    let lastTime = Date.now();

    broadcast(room);

    room.timer = setInterval(() => {
      const now = Date.now();
      const delta = Math.min(0.15, (now - lastTime) / 1000);
      lastTime = now;

      room.remaining = Math.max(
        0,
        room.remaining - delta * 1000
      );

      for (const player of room.players.values()) {
        const speed = 0.008 + player.power * 0.055;
        player.progress = Math.min(
          1,
          player.progress + speed * delta
        );
      }

      const winner = [...room.players.values()]
        .find(player => player.progress >= 1);

      if (winner || room.remaining <= 0) {
        finishRace(room);
        return;
      }

      broadcast(room);
    }, 100);
  });

  socket.on("new-round", () => {
    const room = [...rooms.values()].find(item => item.host === socket.id);

    if (!room || room.status !== "finished") return;

    stopTimer(room);
    resetPlayers(room);

    room.status = "lobby";
    room.remaining = ROUND_MS;
    room.winners = [];

    broadcast(room);
  });

  socket.on("disconnect", () => {
    const code = socket.data.room;
    const room = rooms.get(code);

    if (!room) return;

    if (room.host === socket.id) {
      stopTimer(room);
      io.to(code).emit("room-closed");
      rooms.delete(code);
      return;
    }

    room.players.delete(socket.id);
    broadcast(room);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SCREAM RACE 3 running on port ${PORT}`);
});
