const { createApp } = require('./app');

const app = createApp();
const { server, config, close } = app;

server.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'info',
      event: 'server_started',
      url: `http://${config.host}:${config.port}`,
      mode: app.state.optimizationMode,
      env: config.env
    })
  );
});

// Graceful shutdown handling for zero-downtime rolling / blue-green container drains
async function shutdown(signal) {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), level: 'info', event: 'shutdown_initiated', signal }));
  await close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
