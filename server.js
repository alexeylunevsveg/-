// server.js — регистрация + WebSocket мультиплеер + ключи + раздача игры
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let WebSocketServer;
try { WebSocketServer = require('ws').Server; } catch (e) {
  console.log('⚠ Установи ws: npm install ws');
  process.exit(1);
}

const DEV_CODE = 'dev123';
const KEYS_FILE = path.join(__dirname, 'keys.json');
const USERS_FILE = path.join(__dirname, 'users.json');
const PORT = 3000;

/* ---------- Хранилище ---------- */
let keys = [], users = {};
try { if (fs.existsSync(KEYS_FILE)) keys = JSON.parse(fs.readFileSync(KEYS_FILE,'utf8')); } catch { keys = []; }
try { if (fs.existsSync(USERS_FILE)) users = JSON.parse(fs.readFileSync(USERS_FILE,'utf8')); } catch { users = {}; }
const saveKeys = () => fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2));
const saveUsers = () => fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));

/* ---------- Онлайн-игроки и комнаты ---------- */
const online = new Map();   // nick -> ws
const rooms  = new Map();   // roomId -> { white, black, board, turn, moves }
const invites = new Map();  // nick -> roomId

const MIME = {'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon'};

function json(res, code, data){
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS, GET'});
  res.end(JSON.stringify(data));
}
function body(req){
  return new Promise(r=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{try{r(b?JSON.parse(b):{})}catch{r({})}});});
}

/* ---------- HTTP ---------- */
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return json(res, 204, {});
  const url = req.url.split('?')[0];

  if (req.method === 'POST') {
    const d = await body(req);

    /* --- Регистрация --- */
    if (url === '/api/register') {
      const nick = (d.nick || '').trim().toLowerCase();
      const pass = (d.pass || '').trim();
      if (nick.length < 2 || pass.length < 2) return json(res, 200, {ok:0, msg:'Ник и пароль минимум 2 символа'});
      if (users[nick]) return json(res, 200, {ok:0, msg:'Такой ник уже занят'});
      const hash = crypto.createHash('sha256').update(pass).digest('hex');
      users[nick] = { nick: d.nick.trim(), hash, created: Date.now() };
      saveUsers();
      return json(res, 200, {ok:1, msg:'✅ Регистрация успешна', nick: d.nick.trim()});
    }

    /* --- Вход --- */
    if (url === '/api/login') {
      const nick = (d.nick || '').trim().toLowerCase();
      const pass = (d.pass || '').trim();
      const u = users[nick];
      if (!u) return json(res, 200, {ok:0, msg:'Пользователь не найден'});
      const hash = crypto.createHash('sha256').update(pass).digest('hex');
      if (u.hash !== hash) return json(res, 200, {ok:0, msg:'Неверный пароль'});
      return json(res, 200, {ok:1, msg:'✅ Вход выполнен', nick: u.nick});
    }

    /* --- Онлайн-список --- */
    if (url === '/api/online') {
      return json(res, 200, {ok:1, list: Array.from(online.keys())});
    }

    /* --- Ключи (как было) --- */
    if (d.dev !== DEV_CODE && ['/api/keys','/api/gen','/api/reset'].includes(url))
      return json(res, 200, {ok:0, msg:'Неверный код'});

    if (url === '/api/keys') {
      const list = keys.map(k=>({k:k.k,lbl:k.lbl,used:!!k.used,exp:k.exp||0}));
      return json(res, 200, {ok:1, list});
    }
    if (url === '/api/gen') {
      keys.push({k:'PRO-'+crypto.randomBytes(6).toString('hex').toUpperCase(),lbl:d.lbl||'1 День',dur:+d.dur||86400000,used:false,exp:0});
      saveKeys();
      return json(res, 200, {ok:1, list: keys.map(k=>({k:k.k,lbl:k.lbl,used:!!k.used,exp:k.exp||0}))});
    }
    if (url === '/api/reset') {
      keys.forEach(k=>{k.used=false;k.exp=0;}); saveKeys();
      return json(res, 200, {ok:1, list: keys.map(k=>({k:k.k,lbl:k.lbl,used:false,exp:0}))});
    }
    if (url === '/api/check') {
      const k = keys.find(x=>x.k === (d.key||'').trim());
      if (!k || !k.used) return json(res, 200, {ok:0, msg:'Ключ не активирован'});
      if (k.exp && Date.now()>k.exp) return json(res, 200, {ok:0, msg:'Срок истёк'});
      return json(res, 200, {ok:1, exp:k.exp||0});
    }
    if (url === '/api/activate') {
      const k = keys.find(x=>x.k === (d.key||'').trim());
      if (!k) return json(res, 200, {ok:0, msg:'Ключ не существует'});
      if (k.used && !(k.exp && Date.now()>k.exp)) return json(res, 200, {ok:0, msg:'Ключ занят'});
      k.used = true; k.exp = Date.now() + (k.dur||86400000); saveKeys();
      return json(res, 200, {ok:1, key:k.k, exp:k.exp, msg:'✅ PRO до '+new Date(k.exp).toLocaleString()});
    }

    return json(res, 404, {ok:0, msg:'Not found'});
  }

  /* --- Статика --- */
  if (req.method === 'GET') {
    let file = url === '/' ? '/index.html' : url;
    const full = path.join(__dirname, path.normalize(file).replace(/^(\.\.[\/\\])+/,''));
    if (!full.startsWith(__dirname)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); return res.end('404'); }
      res.writeHead(200, {'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream'});
      res.end(data);
    });
    return;
  }
  res.writeHead(405); res.end();
});

/* ---------- WebSocket: мультиплеер ---------- */
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws.nick = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const t = msg.type;

    /* Вход в онлайн */
    if (t === 'login') {
      const nick = (msg.nick || '').trim();
      if (!nick) return ws.send(JSON.stringify({type:'error', msg:'Ник пуст'}));
      if (online.has(nick)) return ws.send(JSON.stringify({type:'error', msg:'Этот ник уже онлайн'}));
      ws.nick = nick;
      online.set(nick, ws);
      ws.send(JSON.stringify({type:'ok', msg:'Онлайн'}));
      broadcastOnline();
    }

    /* Приглашение на игру */
    if (t === 'invite') {
      const target = online.get(msg.to);
      if (!target) return ws.send(JSON.stringify({type:'error', msg:'Игрок не онлайн'}));
      const roomId = 'r' + crypto.randomBytes(4).toString('hex');
      rooms.set(roomId, { white: ws.nick, black: msg.to, board: null, turn: 'w', moves: [] });
      target.send(JSON.stringify({type:'invited', from: ws.nick, roomId}));
      ws.send(JSON.stringify({type:'invited_ok', roomId, to: msg.to}));
    }

    /* Принятие приглашения */
    if (t === 'accept') {
      const room = rooms.get(msg.roomId);
      if (!room) return ws.send(JSON.stringify({type:'error', msg:'Комната не найдена'}));
      const whiteWs = online.get(room.white);
      const payload = JSON.stringify({type:'start', roomId: msg.roomId, white: room.white, black: room.black});
      if (whiteWs) whiteWs.send(payload);
      ws.send(payload);
    }

    /* Ход в мультиплеере */
    if (t === 'move') {
      const room = rooms.get(msg.roomId);
      if (!room) return;
      const other = room.white === ws.nick ? room.black : room.white;
      const target = online.get(other);
      if (target) target.send(JSON.stringify({type:'move', from: msg.from, to: msg.to, board: msg.board}));
    }

    /* Выход */
    if (t === 'leave') {
      if (ws.nick) { online.delete(ws.nick); broadcastOnline(); }
    }
  });

  ws.on('close', () => {
    if (ws.nick) { online.delete(ws.nick); broadcastOnline(); }
  });
});

function broadcastOnline() {
  const list = Array.from(online.keys());
  const msg = JSON.stringify({type:'online', list});
  online.forEach(ws => { try { ws.send(msg); } catch {} });
}

server.listen(PORT, () => {
  console.log('♟ Server: http://localhost:' + PORT);
  console.log('Код разработчика: ' + DEV_CODE);
  console.log('Ключей: ' + keys.length + ' | Пользователей: ' + Object.keys(users).length);
});