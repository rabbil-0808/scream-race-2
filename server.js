const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));
app.get("/healthz", (_req, res) => res.status(200).send("ok"));

const rooms = new Map();
const ROUND_MS = 60000;
const colors = ["#27d7ff", "#ff4d78", "#b36bff", "#65ed9b", "#ffbd4a", "#fff06a", "#ff7b42", "#7b9dff"];
const code = () => crypto.randomBytes(3).toString("hex").toUpperCase();

function view(room) {
  return {
    code: room.code, status: room.status, remaining: room.remaining,
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, color: p.color, progress: p.progress, power: p.power
    })),
    winners: room.winners || []
  };
}
function send(room) { io.to(room.code).emit("state", view(room)); }

io.on("connection", socket => {
  socket.on("create-room", (_data, cb = () => {}) => {
    let c; do { c = code(); } while (rooms.has(c));
    const room = { code: c, host: socket.id, players: new Map(), status: "lobby", remaining: ROUND_MS, timer: null, winners: [] };
    rooms.set(c, room); socket.data.room = c; socket.join(c);
    cb({ ok: true, code: c, joinUrl: `/join.html?room=${c}` });
    send(room);
  });

  socket.on("join-room", ({ code: c, name } = {}, cb = () => {}) => {
    const room = rooms.get(String(c || "").toUpperCase());
    if (!room) return cb({ ok: false, error: "Комната не найдена. Попросите ведущего создать новую." });
    if (room.status !== "lobby") return cb({ ok: false, error: "Гонка уже началась. Дождитесь следующего раунда." });
    if (room.players.size >= 150) return cb({ ok: false, error: "В комнате максимум 150 игроков." });
    const p = {
      id: socket.id, name: String(name || "Гонщик").trim().slice(0, 18) || "Гонщик",
      color: colors[room.players.size % colors.length], progress: 0, power: 0
    };
    room.players.set(socket.id, p);
    socket.data.room = room.code; socket.join(room.code);
    cb({ ok: true, player: { id: p.id, name: p.name, color: p.color } });
    send(room);
  });

  socket.on("power", value => {
    const room = rooms.get(socket.data.room);
    const p = room && room.players.get(socket.id);
    if (!room || !p || room.status !== "racing") return;
    p.power = Math.max(0, Math.min(1, Number(value) || 0));
  });

  socket.on("start-race", () => {
    const room = [...rooms.values()].find(r => r.host === socket.id);
    if (!room || room.status !== "lobby" || room.players.size === 0) return;
    room.status = "racing"; room.remaining = ROUND_MS; room.winners = [];
    for (const p of room.players.values()) { p.progress = 0; p.power = 0; }
    let last = Date.now(); send(room);
    room.timer = setInterval(() => {
      const now = Date.now(), dt = Math.min(.15, (now - last) / 1000); last = now;
      room.remaining = Math.max(0, room.remaining - dt * 1000);
      for (const p of room.players.values()) p.progress = Math.min(1, p.progress + (.006 + p.power * .055) * dt);
      const sorted = [...room.players.values()].sort((a,b) => b.progress - a.progress);
      if (sorted[0] && sorted[0].progress >= 1 || room.remaining <= 0) {
        room.status = "finished";
        room.winners = sorted.slice(0, 3).map((p, i) => ({ place: i + 1, name: p.name, color: p.color, progress: Math.round(p.progress * 100) }));
        clearInterval(room.timer); room.timer = null;
      }
      send(room);
      if (room.status === "finished") clearInterval(room.timer);
    }, 100);
  });

  socket.on("new-round", () => {
    const room = [...rooms.values()].find(r => r.host === socket.id);
    if (!room || room.status !== "finished") return;
    room.status = "lobby"; room.remaining = ROUND_MS; room.winners = [];
    for (const p of room.players.values()) { p.progress = 0; p.power = 0; }
    send(room);
  });

  socket.on("disconnect", () => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    room.players.delete(socket.id);
    if (room.host === socket.id) {
      clearInterval(room.timer); rooms.delete(room.code);
    } else send(room);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, "0.0.0.0", () => console.log(`Scream Race 2 running on ${PORT}`));
