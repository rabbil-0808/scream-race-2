
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

app.get("/healthz", (req, res) => {
  res.send("SCREAM RACE OK");
});

const PORT = process.env.PORT || 3000;
const ROUND_MS = 111000;
const MIN_POWER = 0.8;

const COLORS = [
  "#27d7ff", "#ff4d78", "#a56bff",
  "#65ed9b", "#ffd34a", "#ff914d",
  "#ff7bd4", "#79bdff", "#ffffff"
];

const rooms = new Map();

function newCode() {
  let code;
  do {
    code = crypto.randomInt(100000, 1000000).toString();
  } while (rooms.has(code));
  return code;
}

function snapshot(room) {
  return {
    code: room.code,
    status: room.status,
    remaining: room.remaining,
    countdown: room.countdown,
    players: [...room.players.values()].map(p => ({
      id: p.id,
      name: p.name,
      color: p.color,
      carId: p.carId,
      vehicle: p.vehicle,
      progress: p.progress,
      power: p.power,
      db: p.db,
      place: p.place
    })),
    winners: room.winners
  };
}

function broadcast(room) {
  io.to(room.code).emit("state", snapshot(room));
}

function stopTimers(room) {
  if (room.timer) clearInterval(room.timer);
  if (room.countdownTimer) clearInterval(room.countdownTimer);
  room.timer = null;
  room.countdownTimer = null;
}

function resetPlayers(room) {
  for (const p of room.players.values()) {
    p.progress = 0;
    p.power = 0;
    p.db = 0;
    p.place = 0;
  }
}

function finishRace(room) {
  if (room.status !== "racing") return;

  stopTimers(room);

  const sorted = [...room.players.values()]
    .sort((a, b) => b.progress - a.progress);

  sorted.forEach((p, i) => {
    p.place = i + 1;
  });

  room.winners = sorted.slice(0, 3).map((p, i) => ({
    place: i + 1,
    id: p.id,
    name: p.name,
    color: p.color,
    carId: p.carId,
    vehicle: p.vehicle,
    progress: Math.round(p.progress * 100)
  }));

  room.status = "finished";
  room.remaining = 0;
  broadcast(room);
}

function startTimer(room) {
  let last = Date.now();

  room.timer = setInterval(() => {
    if (room.status !== "racing") return;

    const now = Date.now();
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now;

    room.remaining = Math.max(0, room.remaining - dt * 1000);

    for (const p of room.players.values()) {
      // Ниже 80% машина стоит.
      // От 80% до 100% скорость зависит от силы крика.
      const speed = p.power >= MIN_POWER
        ? 0.0045 + p.power * 0.0055
        : 0;

      p.progress = Math.min(
        1,
        p.progress + speed * dt
      );
    }

    if (room.remaining <= 0) {
      finishRace(room);
      return;
    }

    broadcast(room);
  }, 100);
}

io.on("connection", socket => {

  socket.on("create-room", (data, callback) => {
    const code = newCode();

    const room = {
      code,
      host: socket.id,
      players: new Map(),
      status: "lobby",
      remaining: ROUND_MS,
      countdown: 0,
      timer: null,
      countdownTimer: null,
      winners: []
    };

    rooms.set(code, room);

    socket.data.room = code;
    socket.data.isHost = true;
    socket.join(code);

    callback?.({
      ok: true,
      code,
      joinUrl: "/join.html?room=" + code
    });

    broadcast(room);
  });

  socket.on("join-room", (data, callback) => {
    const code = String(data?.code || "").trim();
    const name = String(data?.name || "Гонщик")
      .trim()
      .slice(0, 18) || "Гонщик";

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
        error: "Гонка уже началась."
      });
    }

    if (room.players.size >= 150) {
      return callback?.({
        ok: false,
        error: "Комната заполнена."
      });
    }

    const vehicle = String(data?.vehicle || "sportcar");

    const player = {
      id: socket.id,
      name,
      color: COLORS[room.players.size % COLORS.length],
      carId: room.players.size % 9,
      vehicle,
      progress: 0,
      power: 0,
      db: 0,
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
        carId: player.carId,
        vehicle: player.vehicle
      }
    });

    broadcast(room);
  });

  socket.on("power", value => {
    const room = rooms.get(socket.data.room);
    const player = room?.players.get(socket.id);

    if (!room || !player) return;

    const receivedPower =
      typeof value === "object" && value !== null
        ? value.power
        : value;

    const receivedDb =
      typeof value === "object" && value !== null
        ? value.db
        : 0;

    player.db = Math.max(
      0,
      Math.min(120, Number(receivedDb) || 0)
    );

    if (room.status === "racing") {
      player.power = Math.max(
        0,
        Math.min(1, Number(receivedPower) || 0)
      );
    } else {
      player.power = 0;
    }
  });

  socket.on("start-race", () => {
    const room = [...rooms.values()]
      .find(r => r.host === socket.id);

    if (!room || room.status !== "lobby") return;
    if (room.players.size === 0) return;

    stopTimers(room);
    resetPlayers(room);

    room.status = "countdown";
    room.countdown = 3;
    room.remaining = ROUND_MS;
    room.winners = [];

    broadcast(room);

    room.countdownTimer = setInterval(() => {
      room.countdown--;

      if (room.countdown <= 0) {
        clearInterval(room.countdownTimer);
        room.countdownTimer = null;

        room.status = "racing";
        room.remaining = ROUND_MS;

        broadcast(room);
        startTimer(room);
      } else {
        broadcast(room);
      }
    }, 1000);
  });

  socket.on("new-round", () => {
    const room = [...rooms.values()]
      .find(r => r.host === socket.id);

    if (!room || room.status !== "finished") return;

    stopTimers(room);
    resetPlayers(room);

    room.status = "lobby";
    room.remaining = ROUND_MS;
    room.countdown = 0;
    room.winners = [];

    broadcast(room);
  });

  socket.on("disconnect", () => {
    const room = rooms.get(socket.data.room);
    if (!room) return;

    if (room.host === socket.id) {
      stopTimers(room);
      io.to(room.code).emit("room-closed");
      rooms.delete(room.code);
      return;
    }

    room.players.delete(socket.id);
    broadcast(room);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("SCREAM RACE running on port " + PORT);
});
