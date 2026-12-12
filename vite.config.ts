import { defineConfig, type Plugin } from 'vite';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, basename } from 'node:path';

/** Dev-only: POST a JPEG/PNG data URL to /__shot?name=x and it is saved to screenshots/x.jpg (milestone reviews). */
function shotSaver(): Plugin {
  return {
    name: 'shot-saver',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__shot', (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
        const name = basename(new URL(req.url || '', 'http://x').searchParams.get('name') || 'shot').replace(/[^\w.-]/g, '_');
        let body = '';
        req.on('data', c => (body += c));
        req.on('end', () => {
          const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(body);
          if (!m) { res.statusCode = 400; res.end('bad data'); return; }
          const dir = resolve(import.meta.dirname, 'screenshots'); mkdirSync(dir, { recursive: true });
          const file = resolve(dir, `${name}.${m[1] === 'png' ? 'png' : 'jpg'}`);
          writeFileSync(file, Buffer.from(m[2], 'base64'));
          res.end(file);
        });
      });
    },
  };
}

export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000, assetsInlineLimit: 0 },
  server: { port: 5173 },
  plugins: [shotSaver()],
});
