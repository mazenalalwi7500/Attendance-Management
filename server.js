const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const zlib = require('zlib');

const PORT = 3000;
const HOST = '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

const COMPRESSIBLE_TYPES = [
  'text/html',
  'text/css',
  'text/javascript',
  'application/json',
  'image/svg+xml'
];

const server = http.createServer((req, res) => {
  try {
    const parsedUrl = url.parse(req.url);
    let pathname = decodeURIComponent(parsedUrl.pathname || '/');

    // Route shortcuts
    if (pathname === '/' || pathname === '') {
      pathname = '/index.html';
    } else if (pathname === '/dashboard') {
      pathname = '/dashboard.html';
    }

    // Prevent directory traversal
    const safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
    let filePath = path.join(__dirname, safePath);

    fs.stat(filePath, (statErr, stats) => {
      if (statErr) {
        if (statErr.code === 'ENOENT') {
          res.writeHead(404, {
            'Content-Type': 'text/html; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
          });
          res.end('<h1>404 Not Found</h1>', 'utf-8');
        } else {
          res.writeHead(500, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(`Server Error: ${statErr.code}`, 'utf-8');
        }
        return;
      }

      if (stats.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }

      const extname = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[extname] || 'application/octet-stream';
      const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;

      const cacheControl = (extname === '.html' || extname === '.js' || extname === '.mjs' || extname === '.css')
        ? 'no-cache, must-revalidate'
        : 'public, max-age=86400, stale-while-revalidate=3600';

      // Check If-None-Match for 304 Cache hit
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, {
          'ETag': etag,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': cacheControl
        });
        res.end();
        return;
      }

      fs.readFile(filePath, (err, content) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`Server Read Error: ${err.code}`, 'utf-8');
          return;
        }

        const headers = {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'ETag': etag,
          'Cache-Control': cacheControl
        };

        const acceptEncoding = req.headers['accept-encoding'] || '';
        const isCompressible = COMPRESSIBLE_TYPES.some(t => contentType.startsWith(t));

        if (isCompressible && acceptEncoding.includes('gzip')) {
          zlib.gzip(content, (gzipErr, compressed) => {
            if (gzipErr) {
              res.writeHead(200, headers);
              res.end(content);
            } else {
              headers['Content-Encoding'] = 'gzip';
              res.writeHead(200, headers);
              res.end(compressed);
            }
          });
        } else {
          res.writeHead(200, headers);
          res.end(content);
        }
      });
    });
  } catch (error) {
    console.error('Request handling error:', error);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error');
  }
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

server.listen(PORT, HOST, () => {
  console.log(`Server running with compression & caching at http://${HOST}:${PORT}/`);
});
