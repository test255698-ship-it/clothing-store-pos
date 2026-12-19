/** PM2 process manager: pm2 start ecosystem.config.cjs && pm2 save */
module.exports = {
  apps: [
    {
      name: 'clothing-pos-api',
      cwd: './apps/api',
      script: 'dist/server.js',
      instances: 1,
      autorestart: true,
      max_memory_restart: '512M',
      env: { NODE_ENV: 'production' },
    },
  ],
};
