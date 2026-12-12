import { createReceiver } from './app.js';

const port = Number(process.env.PORT ?? 4000);
const corsOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim());

const { app } = createReceiver({ corsOrigins });
app.listen(port, () => {
  console.log(`Chaos Receiver listening on http://localhost:${port}`);
});
