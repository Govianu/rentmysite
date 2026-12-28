// PM2: pm2 start ecosystem.config.js && pm2 save
module.exports = {
  apps: [{
    name: 'govianu-hub',
    script: 'server.js',
    cwd: __dirname,
    instances: 1, // one instance: JSON store + timers live in this process
    exec_mode: 'fork',
    max_memory_restart: '1G', // it runs at ~400 MB with the data loaded; 512M made it restart in a loop during sheet syncs
    env: { NODE_ENV: 'production' },
  }],
};
