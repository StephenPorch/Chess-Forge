#!/usr/bin/env node
/**
 * Zero-dependency local HTTP server for ChessForge PWA (`dist/`).
 * Works directly from Google Drive on any PC without `node_modules`.
 *
 * Usage:
 *   node scripts/serve-local.mjs [--port 4173] [--no-open] [--app]
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const args = process.argv.slice(2);
const noOpen = args.includes('--no-open');
const appMode = args.includes('--app');
const portFlagIdx = args.indexOf('--port');
const parsedPort = Number(
  (portFlagIdx !== -1 && args[portFlagIdx + 1]) || process.env.PORT || 4173,
);
const PORT = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536 ? parsedPort : 4173;
const HOST = '127.0.0.1';
const URL = `http://${HOST}:${PORT}/`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function findChromiumExe() {
  if (process.platform !== 'win32') return null;
  const candidates = [
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function openBrowser(targetUrl) {
  if (noOpen) return;
  try {
    if (process.platform === 'win32') {
      if (appMode) {
        const browserExe = findChromiumExe();
        if (browserExe) {
          spawn(browserExe, [`--app=${targetUrl}`], { detached: true, stdio: 'ignore' }).unref();
          return;
        }
      }
      spawn('cmd.exe', ['/c', 'start', '', targetUrl], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [targetUrl], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [targetUrl], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Fallback: user can open URL manually from console output.
  }
}

function checkAlreadyRunning() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: HOST, port: PORT, path: '/manifest.webmanifest', timeout: 1200 },
      (res) => {
        const isChessForge = res.headers['x-chessforge-server'] === '1';
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve(isChessForge || body.includes('"ChessForge"'));
        });
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function resolveSafeFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  const candidate = path.resolve(DIST_DIR, rel || 'index.html');
  const distPrefix = DIST_DIR.endsWith(path.sep) ? DIST_DIR : DIST_DIR + path.sep;
  if (candidate !== DIST_DIR && !candidate.startsWith(distPrefix)) {
    return null;
  }
  return candidate;
}

function getCacheControl(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm === 'index.html' || norm === 'sw.js' || norm === 'precache-manifest.json') {
    return 'no-cache';
  }
  if (norm.startsWith('assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

function sendFile(res, filePath, method) {
  const ext = path.extname(filePath).toLowerCase();
  const relPath = path.relative(DIST_DIR, filePath);
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': getCacheControl(relPath),
    'X-Content-Type-Options': 'nosniff',
    'X-ChessForge-Server': '1',
  };
  if (relPath.replace(/\\/g, '/') === 'sw.js') {
    headers['Service-Worker-Allowed'] = '/';
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-ChessForge-Server': '1' });
    res.end('Not Found');
    return;
  }

  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  if (method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error(`[ChessForge] Папка сборки не найдена: ${DIST_DIR}`);
  console.error('[ChessForge] Соберите проект локально (npm run build) и синхронизируйте dist/.');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'X-ChessForge-Server': '1' });
    res.end('Method Not Allowed');
    return;
  }

  const candidate = resolveSafeFile(req.url || '/');
  if (!candidate) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-ChessForge-Server': '1' });
    res.end('Forbidden');
    return;
  }

  let target = candidate;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }

  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    sendFile(res, target, method);
    return;
  }

  // SPA fallback only for extensionless navigation paths
  if (!path.extname(candidate)) {
    sendFile(res, path.join(DIST_DIR, 'index.html'), method);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-ChessForge-Server': '1' });
  res.end('Not Found');
});

server.on('error', async (err) => {
  if (err && err.code === 'EADDRINUSE') {
    const running = await checkAlreadyRunning();
    if (running) {
      console.log(`[ChessForge] Сервер уже запущен на ${URL} — открываю окно...`);
      openBrowser(URL);
      process.exit(0);
    }
    console.error(`[ChessForge] Порт ${PORT} занят другим приложением. Запустите с другим портом: node scripts/serve-local.mjs --port 4174`);
    process.exit(1);
  }
  console.error('[ChessForge] Ошибка сервера:', err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('====================================================');
  console.log(`  ChessForge v1.1.2 запущен: ${URL}`);
  console.log('  Не закрывайте это окно, пока занимаетесь.');
  console.log('  Для остановки нажмите Ctrl+C или закройте окно.');
  console.log('====================================================');
  openBrowser(URL);
});
