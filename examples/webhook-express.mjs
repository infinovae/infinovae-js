/**
 * Receives Infinovae's webhook deliveries with Express.
 *
 *   npm install express @infinovae/sdk
 *   INFINOVAE_WEBHOOK_SECRET=… node examples/webhook-express.mjs
 */
import express from 'express';
import { verifyWebhook, WebhookVerificationError } from '@infinovae/sdk';

const app = express();
const secret = process.env.INFINOVAE_WEBHOOK_SECRET;
const processed = new Set(); // a database in real life, kept a few days

// `express.raw`, not `express.json`: the signature is on the body's exact bytes,
// which a parsed-then-rewritten JSON no longer has.
app.post('/infinovae/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const { event, delivery, payload } = await verifyWebhook({
      rawBody: req.body, // a Buffer
      headers: req.headers,
      secret,
    });
    res.sendStatus(200); // fast: long work after answering
    if (processed.has(delivery)) return;
    processed.add(delivery);
    console.log(`${event}:`, payload.data, payload.record);
  } catch (error) {
    if (error instanceof WebhookVerificationError) return res.sendStatus(401);
    console.error(error);
    res.sendStatus(500);
  }
});

app.listen(8080, () => console.log('listening on http://localhost:8080'));
