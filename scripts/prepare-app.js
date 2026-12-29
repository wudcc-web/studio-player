// Builds app/index.html (offline desktop page) from web/index.html (the single source of the UI)
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
let s = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
s = s.replace(/<link rel="manifest"[^>]*>\r?\n/, '')
     .replace(/<link rel="preconnect"[^>]*>\r?\n/g, '')
     .replace(/<link href="https:\/\/fonts\.googleapis\.com[^>]*>/, '<link rel="stylesheet" href="fonts.css">')
     .replace('<link rel="icon" href="icon-192.png">', `<link rel="icon" href="icon-192.png">\n<meta http-equiv="Content-Security-Policy" content="default-src 'self' blob: data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; media-src 'self' blob: data:; img-src 'self' blob: data:; font-src 'self' data:">`);
if (s.includes('fonts.googleapis.com')) throw new Error('Google Fonts link still present');
fs.writeFileSync(path.join(root, 'app', 'index.html'), s);
fs.copyFileSync(path.join(root, 'web', 'remote.html'), path.join(root, 'app', 'remote.html'));
console.log('app/index.html ready');
