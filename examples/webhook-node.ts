/**
 * Receives Infinovae's webhook deliveries with Node's own HTTP server.
 *
 *   INFINOVAE_WEBHOOK_SECRET=… node examples/webhook-node.ts
 */
import { createServer } from 'node:http';
import { verifyWebhook, WebhookVerificationError } from '@infinovae/sdk';

const secret = process.env['INFINOVAE_WEBHOOK_SECRET']!;
// Deliveries already processed: keep them a few days (a database in real life).
const processed = new Set<string>();

createServer(async (request, response) => {
  if (request.method !== 'POST') {
    response.writeHead(405).end();
    return;
  }
  // The raw body, byte for byte: the signature is on these exact bytes.
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  try {
    const { event, delivery, payload } = await verifyWebhook({
      rawBody: Buffer.concat(chunks),
      headers: request.headers,
      secret,
    });
    // Answer fast: anything long is done after the answer.
    response.writeHead(200).end();
    if (processed.has(delivery)) return;
    processed.add(delivery);
    console.log(`${event} in entity ${payload.entity}`, payload.data);
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      response.writeHead(401).end();
      return;
    }
    response.writeHead(500).end();
    console.error(error);
  }
}).listen(8080, () => console.log('listening on http://localhost:8080'));
