// Capture local Resend requests in memory without forwarding credentials or message bodies.
const http = require('node:http');

const messages = [];
http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200).end('ok');
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/messages')) {
    const recipient = new URL(req.url, 'http://localhost').searchParams.get('to');
    const data = recipient
      ? messages.filter((message) => [].concat(message.to || []).includes(recipient))
      : messages;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/emails') {
    res.writeHead(404).end();
    return;
  }

  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 1_000_000) req.destroy();
  });
  req.on('end', () => {
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const id = `local-email-${messages.length + 1}`;
    messages.push({ id, receivedAt: new Date().toISOString(), ...payload });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
  });
}).listen(4000, '0.0.0.0');
