const fs = require('node:fs/promises');
const path = require('node:path');
const {imageEdge}=require('./render-images.cjs');

// Only whitelisted names are served, so a request path can never walk outside public/.
const EXACT = {
  '/': 'index.html', '/noodle/': 'noodle/game.html', '/overtime/': 'overtime/overlay.html', '/feeding/': 'feeding/game.html', '/lottery/':'lottery/game.html', '/lottery/grid/':'lottery/grid.html', '/number-bomb/':'number-bomb/game.html', '/roulette/':'roulette/game.html', '/dice/':'dice/game.html', '/fuweng/':'fuweng/game.html', '/fuweng/play/':'fuweng/play.html', '/blackjack/':'blackjack/game.html', '/mower/':'mower/game.html', '/danmaku/':'danmaku/overlay.html', '/danmaku/float/':'danmaku/float.html', '/battle/':'battle/game.html', '/entrance/':'entrance/player.html', '/song/':'song/overlay.html', '/song/meter/':'song/meter.html', '/draw-guess/':'draw-guess/game.html', '/draw/':'draw-guess/player.html', '/gift-record/':'gift-wall/record.html', '/gift-effects/':'gift-wall/effects.html',
  ...Object.fromEntries(['app.js', 'fonts.js', 'diagnostics.js', 'console-shared.js', 'events.js', 'game-panels.js', 'style.css', 'logo.svg', 'app-icon.png',
    'noodle-console.js', 'noodle-console.css', 'overtime-console.js', 'overtime-console.css', 'overtime-combo-console.js', 'overtime-combo-console.css', 'feeding-console.js', 'feeding-console.css', 'lottery-console.js', 'lottery-grid-console.js', 'lottery-console.css', 'number-bomb-console.js', 'number-bomb-console.css', 'draw-guess-console.js', 'draw-guess-console.css', 'roulette-console.js', 'roulette-console.css', 'dice-console.js', 'dice-console.css', 'fuweng-console.js', 'fuweng-console.css', 'relay-console.js', 'blackjack-console.js', 'blackjack-console.css', 'mower-console.js', 'mower-console.css', 'battle-console.js', 'robot-console.js', 'robot-console.css', 'license-console.js', 'shop-console.js', 'shop-console.css', 'license-console.css', 'gift-snapshot-console.js', 'danmaku-console.js', 'danmaku-console.css', 'update-console.js', 'update-console.css', 'contact-console.js', 'contact-console.css', 'idle-kick-card.js', 'sidebar-tabs.js', 'song-console.js', 'song-console.css', 'gift-wall-console.js', 'gift-video-console.js', 'gift-wall-console.css'].map(name => ['/' + name, name]))
};
const PATTERNS = [
  /^\/danmaku\/(?:[a-z-]+\.(?:js|css)|bubbles\/[a-z0-9-]+\.png)$/,
  /^\/battle\/(?:[a-z-]+\.(?:js|css)|assets\/[a-z_]+\.(?:png|json))$/,
  /^\/number-bomb\/[a-z-]+\.(?:js|css)$/,
  /^\/draw-guess\/[a-z-]+\.(?:js|css)$/,
  /^\/roulette\/(?:[a-z-]+\.(?:js|css)|assets\/[a-z-]+\.webp)$/,
  /^\/dice\/(?:[a-z-]+\.(?:js|css)|assets\/[a-z0-9-]+\.webp|sounds\/[a-z0-9-]+\.mp3)$/,
  /^\/fuweng\/(?:[a-z-]+\.(?:js|css|json)|assets\/[a-z0-9-]+\.webp)$/,
  /^\/blackjack\/(?:[a-z-]+\.(?:js|css)|assets\/[a-z0-9-]+\.webp|sounds\/[a-z0-9-]+\.mp3)$/,
  /^\/mower\/[a-z-]+\.(?:js|css)$/,
  /^\/entrance\/[a-z-]+\.(?:js|css)$/,
  /^\/song\/[a-z-]+\.(?:js|css)$/,
  /^\/gift-wall\/(?:[a-z-]+\.(?:js|css)|frames\/[a-z]+\.png)$/,
  /^\/lottery\/[a-z-]+\.(?:js|css)$/,
  /^\/noodle\/(?:[a-z-]+\.(?:js|css)|assets\/[a-z_-]+\.(?:png|gif|svg))$/,
  /^\/overtime\/[a-z-]+\.(?:js|css|svg)$/,
  /^\/feeding\/(?:[a-z-]+\.(?:js|css)|assets\/(?:[a-z_]+\/)?[a-z_]+\.(?:png|svg))$/
];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.json': 'application/json', '.mp3': 'audio/mpeg' };

function publicFile(pathname) {
  const rendered=pathname.match(/^\/noodle\/(?:render|thumb)\/([a-z_-]+)\.png$/);
  if(rendered)return 'noodle/assets/'+rendered[1]+'.png';
  const feeding=pathname.match(/^\/feeding\/thumb\/((?:[a-z_]+\/)?[a-z_]+\.png)$/);
  if(feeding)return 'feeding/assets/'+feeding[1];
  return EXACT[pathname] || (PATTERNS.some(pattern => pattern.test(pathname)) ? pathname.slice(1) : null);
}

async function servePublic(res, publicDir, pathname, images, cacheDir) {
  const file = publicFile(pathname);
  if (!file) return false;
  const source=path.join(publicDir,file),rendered=/^\/(?:noodle|feeding)\/(render|thumb)\//.exec(pathname);
  const body = rendered?await images.get(source,rendered[1]==='thumb'?128:imageEdge(path.basename(file,'.png')),cacheDir):await fs.readFile(source);
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': /\.(png|gif|webp|mp3)$/.test(file) ? 'public, max-age=86400' : 'no-cache' });
  res.end(body);
  return true;
}

module.exports = { publicFile, servePublic };
