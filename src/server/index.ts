import { createApp } from './app.js';
import { WorkbenchStore } from './db.js';

const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT ?? '4192', 10);

const store = new WorkbenchStore(process.env.LEVELS_WORKBENCH_DB);
const app = createApp(store);

app.listen(PORT, HOST, () => {
  console.log(`Levels Evidence Workbench (independent prototype) listening on http://${HOST}:${PORT}`);
  console.log(`SQLite WAL database: ${store.dbPath}`);
});
