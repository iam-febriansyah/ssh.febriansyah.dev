import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import { Client as SSHClient } from 'ssh2';

const app = express();
const server = createServer(app);

// Serve static files (index.html, etc.) from ./public
app.use(express.static('public'));

// WebSocket for SSH
const wss = new WebSocketServer({ server, path: '/ssh' });

wss.on('connection', (ws) => {
  let conn = null;

  ws.on('message', async (msgBuf) => {
    let msg;
    try {
      msg = JSON.parse(msgBuf.toString());
    } catch {
      return;
    }

    // Step 1: Client sends "connect" with creds
    if (msg.type === 'connect') {
      if (conn) return; // already connected

      const { host, port = 22, username, password, privateKey, passphrase } = msg;
      conn = new SSHClient();

      conn
        .on('ready', () => {
          ws.send(JSON.stringify({ type: 'status', data: 'SSH connected. Opening shell...' }));

          // open interactive shell
          conn.shell({ term: 'xterm-256color' }, (err, stream) => {
            if (err) {
              ws.send(JSON.stringify({ type: 'error', data: String(err) }));
              ws.close();
              conn.end();
              return;
            }

            // Pipe SSH -> WS
            stream.on('data', (data) => {
              ws.send(JSON.stringify({ type: 'data', data: data.toString('utf8') }));
            });

            stream.stderr?.on('data', (data) => {
              ws.send(JSON.stringify({ type: 'data', data: data.toString('utf8') }));
            });

            stream.on('close', () => {
              ws.send(JSON.stringify({ type: 'status', data: 'Shell closed.' }));
              ws.close();
              conn.end();
            });

            // Keep a reference for typing input & resize
            ws._sshStream = stream;
          });
        })
        .on('error', (err) => {
          ws.send(JSON.stringify({ type: 'error', data: `SSH error: ${err.message}` }));
          ws.close();
        })
        .on('end', () => {
          ws.send(JSON.stringify({ type: 'status', data: 'SSH connection ended.' }));
          ws.close();
        })
        .connect({
          host,
          port,
          username,
          // pilih salah satu credential: password atau privateKey
          ...(password ? { password } : {}),
          ...(privateKey ? { privateKey, passphrase } : {}),
          keepaliveInterval: 15000,
          readyTimeout: 20000
        });
    }

    // Step 2: Terminal input from client
    if (msg.type === 'input' && ws._sshStream) {
      ws._sshStream.write(msg.data);
    }

    // Step 3: Resize pty
    if (msg.type === 'resize' && ws._sshStream) {
      const { cols, rows } = msg;
      try {
        ws._sshStream.setWindow(rows, cols, 600, 800);
      } catch {}
    }
  });

  ws.on('close', () => {
    try { ws._sshStream?.end(); } catch {}
    try { conn?.end(); } catch {}
  });
});

const PORT = 2004;
server.listen(PORT, () => {
  console.log(`Web SSH running: http://localhost:${PORT}`);
});
